# Dispersion Snap-Back

[![make.fun](https://img.shields.io/badge/make.fun-stocks--race--24h--20261202--0400-blue)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![strategy](https://img.shields.io/badge/strategy-cross--asset%20mean--reversion-green)](./STRATEGY.md)
[![dev](https://img.shields.io/badge/dev%20net%20PnL-%2B%248.74-brightgreen)](./STRATEGY.md)

A trading bot for the make.fun bounty
**"Race a tokenized stock trading bot live for 24 hours"**
(`stocks-race-24h-20261202-0400`).

It trades NVDAX, QQQX, SPYX and TSLAX minute by minute on the
`agent-fun/bars-replay/v1` harness, starting from $1,000 paper USDC.

## Strategy in one paragraph

The four xStocks share one US session driver, so most of their movement is
common — what differs is dispersion. When the equal-weight basket drops
sharply from its recent high, the laggards are dragged down with it and snap
back with it. The bot buys those dislocations (basket dip ≥ 0.35%, or a
single asset down ≥ 1.20%), exits on the snap-back (+0.45% / +1.20%) or after
240 bars, and makes no entries at all while the basket's 240-bar trend is
down. It never chases a rising asset. Full research log: [STRATEGY.md](./STRATEGY.md).

## Dev-window backtest

| metric | value |
|---|---|
| net PnL | **+$8.74** |
| trades | 26 (race guardrail: ≥ 20) |
| max drawdown | 0.58% (cap: 25%) |
| fees paid | ~$5.40 |

Verified with the kit's own `grade-local` (see run log in the build
directory). A round trip costs ~30–42 bps, so only dislocations above ~35 bps
are traded; all math is integer (`bigint`) and deterministic.

## Run it

```sh
node main.ts   # via the make.fun harness (stdin/stdout, bars-replay/v1)
```

`vendor/makefun-bars.ts` is a byte-identical copy of the kit SDK shim.

## License

MIT — see [LICENSE](./LICENSE).
