# Fee-bump deadlines at the block-time boundary

PR #14 gives every replacement a fresh deadline on both signing paths. With the same signing and inclusion schedule, a one-bin withdrawal and a 60-bin withdrawal behaved identically. Both succeeded exactly at the deadline and both expired one second later. This verifies a way a corrected call can still expire. The simulation cannot establish the inclusion delay or cause of a particular live withdrawal.

## What ran

The suite calls the real builders, signing wrappers and `submitWithConfirmation`. Vitest controls the wall clock, and the two SDK signing calls, broadcasts and status reads are mock functions. Every test blocks unexpected `fetch` calls. A simulated block applies the inclusive deadline comparison used by the v1.2 routers. [Liquidity router source](https://api.hiro.so/v2/contracts/source/SM1FKXGNZJWSTWDWXQZJNF7B5TV5ZB235JTCXYXKD/dlmm-liquidity-router-v-1-2) · [Swap router source](https://api.hiro.so/v2/contracts/source/SM1FKXGNZJWSTWDWXQZJNF7B5TV5ZB235JTCXYXKD/dlmm-swap-router-v-1-2)

| Cases | Observed behavior at the fix |
| --- | --- |
| 4 call shapes | Add, swap and 1- and 60-bin withdrawals each confirmed on attempt 4. Initial and replacement fees were 50,000, 75,000, 112,500 and 150,000 µSTX. The mock SDK saw `floor(sign time / 1000) + TTL` at every call, including across a UTC day boundary. |
| 6 paired withdrawal cases | Both sizes used a 4 s TTL, 7 s confirmation window and 4 s inclusion delay on the last attempt. Offsets of −2, 0 and +1 s on the block clock gave success, success and expiry respectively. The immediate cause was the block timestamp, with call size held independent of timing. |
| 3 retry cases | An original confirmed while the replacement broadcast was awaiting its result. A temporary status failure recovered on the next poll. A non-round ceiling of 93,017 µSTX stopped retries after two bumps with bump budget remaining. |

Each case checks the fixed nonce, all arguments other than the deadline, post-conditions and their mode, the contract/function, and the fee ceiling. A resolved run observes one terminal status for its included candidate. A cap timeout observes none. Advancing four more confirmation windows produced no additional signing or polling.

## Reproduction and limits

Run `npm ci`, then `npm test -- test/replacementClock.test.ts --reporter=verbose`. Use the same test file on all three revisions. SHA-256 of the file as run was `7f0d00ae2f9f7b90c340c9c9bab81ad36565916d5768228111f04059b41f1cf5`.

| Commit | Focused suite |
| --- | --- |
| `ea8e6895fa8d88f4e21ea78dc51cdebbc79e66ee` (before) | 13 failed at the per-sign deadline assertion. The expiry stamp stayed at its prepared value. |
| `49d52760286fdbe1725341ee55279c40aab4f696` (PR #14) | 13 passed |
| `a447820d9a484768650f65116fc4d59f0912b7a5` (main) | 13 passed |

The common pre-fix failure isolates timestamp refresh. The race, status-recovery and fee-cap assertions also protect existing behavior. Node 26.13.0 on Windows passed typecheck and build. The full suite passed 241 of 243 tests. The same two existing POSIX permission assertions in `test/console.test.ts` failed with the new suite excluded (228 of 230 passed). Windows returned 0666 where those tests require 0600. [Runner output](replacement-clock-output.txt)

The fork also runs the repository's [Ubuntu / Node 20 workflow](https://github.com/numnabad/bitflow-market-maker-public/pull/1/checks) on this branch.
