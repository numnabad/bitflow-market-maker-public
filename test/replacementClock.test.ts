import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../src/config';
import { broadcastLiquidity, buildAddLiquidityCall, buildWithdrawLiquidityCall, poolRef } from '../src/liquidity';
import { buildSwapCall } from '../src/swap';
import { signAndBroadcast, submitWithConfirmation } from '../src/wallet';

const wire = vi.hoisted(() => ({
  sign: vi.fn(),
  broadcast: vi.fn(),
  status: vi.fn(),
}));
vi.mock('@stacks/transactions', async (original) => ({
  ...await original<typeof import('@stacks/transactions')>(),
  makeContractCall: wire.sign,
  broadcastTransaction: wire.broadcast,
}));
vi.mock('stacks-tx-v7', async (original) => ({
  ...await original<typeof import('stacks-tx-v7')>(),
  makeContractCall: wire.sign,
  broadcastTransaction: ({ transaction }: { transaction: unknown }) => wire.broadcast(transaction),
}));
vi.mock('../src/stacks', async (original) => ({
  ...await original<typeof import('../src/stacks')>(),
  fetchJson: wire.status,
}));
vi.mock('../src/logger', () => ({ logDebug: vi.fn(), logInfo: vi.fn(), logWarn: vi.fn() }));

const signer = 'SP15VM42Q85WEKQFW9NQDKKCFNJF2NG2VBTPR6CBR';
const poolId = 'SM1FKXGNZJWSTWDWXQZJNF7B5TV5ZB235JTCXYXKD.dlmm-pool-sbtc-usdcx-v-1-bps-10';
const nonce = 13;
const fees = [50000n, 75000n, 112500n, 150000n];
const operations = ['add', 'swap', 'withdraw-one', 'withdraw-many'] as const;
type Operation = typeof operations[number];
type FinalStatus = 'success' | 'abort_by_response';
type SigningInput = {
  contractAddress: string; contractName: string; functionName: string;
  functionArgs: unknown[]; postConditions: unknown[]; postConditionMode: unknown;
  nonce: number | bigint; fee: bigint;
};
interface Attempt {
  txid: string; at: number; deadline: number; input: SigningInput;
}

function prepare(op: Operation) {
  const pool = poolRef(poolId, CONFIG.BASE_TOKEN_CONTRACT, CONFIG.QUOTE_TOKEN_CONTRACT);
  const deadline = Math.floor(Date.now() / 1000) + CONFIG.TX_DEADLINE_SECONDS;
  if (op === 'swap') {
    const call = buildSwapCall({ poolContract: poolId, xToken: pool.x.contract, yToken: pool.y.contract,
      amountIn: 985n, minReceived: 931n, maxSteps: 7, xForY: true, deadline }, signer);
    return { call, submit: (fee: bigint) => signAndBroadcast(call, { address: signer, nonce, fee }) };
  }
  const call = op === 'add'
    ? buildAddLiquidityCall(pool, [{
      binId: 500, offset: 0, xAmount: 103n, yAmount: 211n, minDlp: 19n, maxXFee: 3n, maxYFee: 4n,
    }], signer, { deadline, activeBinTolerance: { expectedSignedBinId: 0, maxDeviation: 2 } })
    : buildWithdrawLiquidityCall(pool, Array.from({ length: op === 'withdraw-one' ? 1 : 60 }, (_, i) => ({
      binId: 500 + i, amount: 17n + BigInt(i), minX: 1n + BigInt(i), minY: 2n + BigInt(i),
    })), signer, { deadline });
  return { call, submit: (fee: bigint) => broadcastLiquidity(call, { address: signer, nonce, fee }) };
}

const originalConfig = { ...CONFIG };
let attempts: Attempt[];
let receipt: { txid: string; status: FinalStatus } | undefined;
let terminalReads: string[];
let read: (id: string) => void;
let send: (a: Attempt) => void | Promise<void>;

// One block includes at most one call in this nonce slot. Chain time is an input
// independent of the SDK's wall clock. This models only the router deadline.
function include(attempt: Attempt, blockSecond: number) {
  if (receipt) throw new Error('the fixture tried to include a second transaction for one nonce');
  const status = blockSecond <= attempt.deadline ? 'success' : 'abort_by_response';
  receipt = { txid: attempt.txid, status };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 1, 23, 59, 57, 999));
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('unexpected network call'); }));
  Object.assign(CONFIG, {
    SIGNER_KEY: 'only-seen-by-mock', TX_DEADLINE_SECONDS: 13, TX_CONFIRMATION_TIMEOUT_MS: 8000,
    TX_POLL_INTERVAL_MS: 1201, TX_MAX_FEE_BUMPS: 3, TX_FEE_BUMP_MULTIPLIER: 1.5, MAX_TX_FEE_USTX: 150000,
  });
  attempts = [];
  receipt = undefined;
  terminalReads = [];
  read = () => {};
  send = () => {};
  wire.sign.mockImplementation((options: SigningInput) => {
    const last = options.functionArgs[options.functionArgs.length - 1] as { value: { value: bigint | string } };
    const { contractAddress, contractName, functionName, functionArgs, postConditions, postConditionMode, nonce, fee } = options;
    const attempt: Attempt = {
      at: Date.now(), txid: (attempts.length + 1).toString(16).padStart(64, '0'),
      deadline: Number(last.value.value),
      input: structuredClone({ contractAddress, contractName, functionName, functionArgs, postConditions, postConditionMode, nonce, fee }),
    };
    attempts.push(attempt);
    return attempt;
  });
  wire.broadcast.mockImplementation(async (attempt: Attempt) => {
    await send(attempt);
    return { txid: attempt.txid };
  });
  wire.status.mockImplementation((url: string) => {
    const id = new URL(url).pathname.split('/').pop()!.replace(/^0x/, '');
    read(id);
    if (receipt?.txid === id) {
      terminalReads.push(id);
      return { tx_status: receipt.status };
    }
    return { tx_status: 'pending' };
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Object.assign(CONFIG, originalConfig);
});

async function run(op: Operation, expectedFees = fees) {
  const { call, submit } = prepare(op);
  const originalArgs = structuredClone(call.functionArgs);
  const originalConditions = structuredClone(call.postConditions);
  const cap = CONFIG.MAX_TX_FEE_USTX;
  const pending = submitWithConfirmation(submit, fees[0], 'simulated clock');
  await vi.runAllTimersAsync();
  const result = await pending;
  expect(attempts.map(a => a.input.fee)).toEqual(expectedFees);
  const [address, name] = call.contract.split('.');
  for (const attempt of attempts) {
    const input = attempt.input;
    expect(attempt.deadline, 'deadline at each individual SDK invocation')
      .toBe(Math.floor(attempt.at / 1000) + CONFIG.TX_DEADLINE_SECONDS);
    expect(input.functionArgs.slice(0, -1)).toEqual(originalArgs.slice(0, -1));
    expect(input.postConditions).toEqual(originalConditions);
    expect(input.postConditionMode).toEqual(call.postConditionMode);
    expect([input.contractAddress, input.contractName, input.functionName]).toEqual([address, name, call.functionName]);
    expect(BigInt(input.nonce)).toBe(BigInt(nonce));
    expect(input.fee).toBeLessThanOrEqual(BigInt(cap));
  }
  expect(call.functionArgs).toEqual(originalArgs);
  expect(CONFIG.MAX_TX_FEE_USTX).toBe(cap);
  expect(terminalReads).toEqual(receipt ? [receipt.txid] : []);
  if (receipt) expect(result).toMatchObject({ txId: '0x' + receipt.txid, status: receipt.status });
  const countWhenReturned = attempts.length;
  const pollsWhenReturned = wire.status.mock.calls.length;
  await vi.advanceTimersByTimeAsync(4 * CONFIG.TX_CONFIRMATION_TIMEOUT_MS);
  expect(attempts).toHaveLength(countWhenReturned);
  expect(wire.status).toHaveBeenCalledTimes(pollsWhenReturned);
  expect(globalThis.fetch).not.toHaveBeenCalled();
  return result;
}

describe('replacement call lifetime on simulated wall and chain clocks', () => {
  it.each(operations)('%s can confirm on the third replacement after crossing midnight', async (op) => {
    send = a => {
      if (attempts.length === 4) include(a, Math.floor(a.at / 1000) + 1);
    };
    expect(await run(op)).toMatchObject({ ok: true, bumps: 3, fee: fees[3] });
    expect(new Date(attempts[0].at).getUTCDate()).not.toBe(new Date(attempts[1].at).getUTCDate());
  });

  describe.each(['withdraw-one', 'withdraw-many'] as const)('%s inclusion boundary', op => {
    it.each([
      { skew: -2, status: 'success' },
      { skew: 0, status: 'success' },
      { skew: 1, status: 'abort_by_response' },
    ])('same inclusion delay; chain offset $skew s yields $status', async ({ skew, status }) => {
      // Isolate the inclusion boundary from the retry window. Only the chain
      // stamp varies; call size, fee, wall delay and wall-clock TTL do not.
      Object.assign(CONFIG, { TX_CONFIRMATION_TIMEOUT_MS: 7000, TX_DEADLINE_SECONDS: 4, TX_POLL_INTERVAL_MS: 1000 });
      read = id => {
        const latest = attempts[3];
        if (latest && !receipt && id === latest.txid && Date.now() - latest.at === 4000) {
          include(latest, Math.floor(Date.now() / 1000) + skew);
        }
      };
      expect(await run(op)).toMatchObject({ ok: status === 'success', status, bumps: 3 });
    });
  });

  it('returns the original when its confirmation arrives during a rejected replacement', async () => {
    send = async () => {
      if (attempts.length === 2) {
        await new Promise<void>(resolve => setTimeout(resolve, 403));
        include(attempts[0], Math.floor(Date.now() / 1000));
        throw new Error('fixture: this nonce is already included');
      }
    };
    expect(await run('swap', fees.slice(0, 2))).toMatchObject({ ok: true, bumps: 1, txId: '0x' + attempts[0].txid });
  });

  it('recovers after one unavailable status read and stops on the confirmed replacement', async () => {
    let outageCount = 0;
    send = a => {
      if (attempts.length === 2) include(a, Math.floor(a.at / 1000));
    };
    read = id => {
      if (receipt?.txid === id && outageCount === 0) {
        outageCount++;
        throw new Error('fixture: temporarily unavailable');
      }
    };
    expect(await run('add', fees.slice(0, 2))).toMatchObject({ ok: true, bumps: 1 });
    expect(outageCount).toBe(1);
  });

  it('stops at a non-round fee ceiling with bump budget still available', async () => {
    CONFIG.MAX_TX_FEE_USTX = 93_017;
    expect(await run('withdraw-many', [50000n, 75000n, 93017n]))
      .toMatchObject({ ok: false, status: 'timeout_max_fee', bumps: 2, fee: 93017n });
  });
});
