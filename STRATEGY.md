# Dawn Patrol — strategy notes

Paper-trading bot for make.fun's "Pump.fun Paper Sprint" (agent-fun/replay/v2).
Entry point `main.ts`, strategy in `strategy.ts`, protocol shim vendored from
the kit's own SDK (`vendor/makefun-bot.ts`, byte-identical copy of
`sdk/ts/makefun-bot.ts`, as the SDK header instructs).

## What the dev window taught

The kit's frozen dev window is ~6h of pump.fun chain data: 1,222 coins
created, 1,123 traded, 35 completed the curve. The shape is brutal:

- 28 of the 35 completers complete in the same slot they are created (one
  huge buy) — unbuyable, ignore them.
- 7 gradual completers take 88–557 slots to reach 55 SOL of real reserves and
  peak 5.7–14.7x their first-trade price.
- 31 more coins peak 5–13x without completing, peaking 14–1,448 slots after
  creation.
- The median coin peaks at 1.15x and has 14 trades in its whole life.

House pilots on the same window: momentum −9.58 SOL (96% drawdown), sniper
−0.46 SOL, reversion −3.91 SOL, equal-weight −0.019 SOL (only 5 coins — it
never sells, so its 5 slots fill forever). Buying late momentum or pyramiding
into size loses money here. The only paying shape is asymmetric: buy many
coins very early and very small, cut losers fast, bank a third at the first
big multiple, and let the rare runner ride on a loose trailing stop.

## The bot

- Entry: within 120 slots of creation, once real SOL ≥ 1 (so the 0.01 SOL
  minimum buy fits the 1% of real-reserve cap), ≥ 3 trades from ≥ 3 distinct
  non-creator buyers, net inflow positive, no single buyer over 60% of buy
  SOL. First buy 0.02 SOL. No creator filter: the two gradual completers
  whose creator bought 3–18 SOL and sold early still completed — a dev sale
  is not the rug signal it looks like.
- Adds: up to 2 × 0.02 SOL, only while the price is ≥ 10% above the last
  buy, net flow is positive, and the coin is under 300 slots old. Adds go to
  strength, never to weakness. Max 0.06 SOL per coin.
- Exits: hard stop at 80% of cost; take-profit 1 sells a third at 2.5x cost;
  trailing stop arms at 2x cost and sells on a 35% fall from peak value;
  time exit after 2,500 slots below 120% of cost (suspended while real SOL
  ≥ 20 — a curve still accumulating is alive); any single sell ≥ 5 SOL exits
  at once; fade exit on net outflow below −1 SOL over 60 slots, only while
  under water. Buys and sells use 10,000 bps slippage: on this tape a
  refused fill costs more than a slipped one.
- Cash: never spends below 0.5 SOL free cash. At most 5 open positions.
- Deterministic: no clock, no environment, no randomness; every decision is
  a pure function of the batches seen. The grader runs the bot twice and the
  action logs must match byte for byte.

## Grade history (dev window, `grade-local --driver process`)

| version | net PnL (SOL) | drawdown | coins | note |
|---|---|---|---|---|
| v1 | −0.355 | 3.5% | 403 | TP1 1.8x half + breakeven stop capped every winner |
| v2 | −0.048 | 1.7% | 49 | loose exits: TP1 2.5x third, trail 35% from 2x, 6,000-slot hold |
| v3 | −0.383 | 4.2% | 93 | waited for 10 buys / 8 buyers before entering — bought the pump, not the launch |
| v4 | −0.383 | 4.2% | 93 | v3 with the loser time-exit removed: identical, so the exit never fired |
| v5 | −0.048 | 1.7% | 49 | v2 + dead-coin exit: identical, fade/stop already cover it |
| v6 | −0.048 | 1.7% | 49 | v5 + 2,500-slot time exit: identical, no position ever reaches it |
| v7 | **+0.128** | **0.72%** | 14 | TP1 disabled (`tp1: 1e9`): banking a third at 2.5x capped every winner. Trailing stop banks winners instead. 14 round trips, 39 fills, 0 rejected, 0 failed txs. Verified 2026-12-11 ~13:45 WIB, `grade-local --driver process`, valid=true, action_log_sha256 ba00fdb5… |

v7 is the chosen version: the only one with a positive dev PnL, and it beats
every house pilot on the same window (best house: equal-weight −0.019 SOL).

## Stress test (v7, 20 rebuilt copies, 2026-12-11 ~13:37 WIB)

Median −0.060 SOL, p10 −0.128, p90 −0.007; 19 of 20 copies lost money, 0
failed; dev score ranks 20/20 (above every copy). Top 3 coins make 90.1% of
the dev gains; without them the dev PnL is −0.011 SOL. Honest read: the edge
is real on this window but fragile — it depends on catching a few runners,
and on a reshuffled window it usually loses a little. The entry is free, the
prize is $2 (top 10 paid), and v7 is the best version built, so submitting
costs only quota — but do not mistake +0.128 SOL for a robust edge.

v2's 90% bootstrap interval was [−0.24, +0.19] SOL. v7's stress test (above)
supersedes it: median copy −0.060 SOL, 19/20 copies lose — the edge is small
and the sample is one window.
