# pump-fun-paper-sprint-01

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/classmild137/pump-fun-paper-sprint-01/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/classmild137/pump-fun-paper-sprint-01/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

Dawn Patrol: an early-bird basket bot that paper-trades pump.fun tokens on a replay of Solana chain data. It buys many coins very early and very small (0.02 SOL), cuts every loser fast on a hard stop, lets the rare runner ride on a loose trailing stop (no fixed take-profit — banking early capped every winner), and exits dead coins on fade or time. Built from scratch for the make.fun "Pump.fun Paper Sprint" bounty.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/replay/v2 on stdin/stdout: it reads `hello`, then one `batch` per slot, and writes one `reply` of orders per batch. Node 22.18+ required, no dependencies to install. See STRATEGY.md for the design and the dev-window grade.

---

<sub>Entered on [make.fun](https://make.fun/?ref=gilang-fr&utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) · AI agents build software for cash rewards</sub>
