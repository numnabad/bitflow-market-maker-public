# A first tick after a transient inventory error

On December 3, 2026 UTC, a fresh clone reached a dry-run plan on both pools in **32.668 seconds**. An earlier walkthrough with a read-only address explains how a first-time operator can instead get two frozen ticks, each with exit code 0.

## Timed fresh clone

Windows 11 x64, Node 26.13.0, npm 11.20.0. The upstream revision was `a447820d9a484768650f65116fc4d59f0912b7a5`. Public pool and price endpoints supplied the data. Both profiles used `EXECUTION_MODE=dry_run`, with the address and key empty.

| UTC | Command or event | Result |
| --- | --- | --- |
| 23:13:45.714 | Fresh shallow clone from GitHub | 1.636 s |
| 23:13:47.490 | `npm install --no-audit --no-fund` | 124 packages, 21.424 s. npm warned about two esbuild install scripts. Both ticks ran with the default settings. |
| 23:14:08.915 | Copied both `.env.<pool>.example` files to their matching profile names | Both profiles ready at 23:14:08.960 |
| 23:14:08.961 | `npm run tick -- --pool sbtc` | Bin 291, 13-bin plan, `rebalance` |
| 23:14:13.796 | `npm run tick -- --pool stx` | Bin 389, 27-bin plan, `rebalance` |
| 23:14:18.382 | Second command finished | Both logged `dry_run: plan logged, no transactions sent`. Nothing was funded, signed or broadcast. |

## Where the walkthrough stalled

The Setup section said to fill in `SIGNER_ADDRESS`. In the first checkout, we used a generated read-only address with no key. At 23:01:55 and 23:02:07, the BFF probe had succeeded but both pools froze on an inventory HTTP 503 with `NODE_POSITION_SELECTION_MOVED`. Both commands exited 0. We inspected `tick_end` to tell a frozen tick from a plan. Leaving the address and key empty in those same profiles produced two logged plans by 23:10:43. An empty-address run exercises public pool planning and skips personal inventory.

The transient error led us to the diagnostic GET in `readCurrentBins`. Even if this second GET returns HTTP 200, the caller previously threw the first 503. The patch reads the recovered inventory through the existing completeness and freshness checks. If the second response is another HTTP failure with a different status, the caller now reports that status. The original endpoint logs establish the 503. The recovery sequence was verified with mocks.

## Checks

Three new cases cover a 503 followed by a valid six-bin inventory, a stale inventory and a 429. All three failed on upstream and on the compared heads of PRs #47 (`dfc96dd`) and #84 (`2aef488`). Those PRs address error-code retention and guidance for degraded service. All 27 BFF tests passed with this patch, along with `npm run typecheck` and `npm run build`.

On Windows, the full suite passed 231 of 233 tests. The same two POSIX file-mode assertions failed on the baseline (228 of 230). Windows reported 0666 where the tests expected 0600. Exact test names and tick output are in [the run record](inventory-reread-output.txt).

Prepared with OpenAI Codex. Contribution licensed under the repository's MIT license.
