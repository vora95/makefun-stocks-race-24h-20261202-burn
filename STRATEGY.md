# Dispersion Snap-Back — strategy notes

## Idea
The four xStocks (NVDAX, QQQX, SPYX, TSLAX) share one US session driver, so
most minute-to-minute movement is common. What differs is **dispersion**:
when the equal-weight basket drops sharply from its recent high, the
laggards are dragged down with it and snap back with it. This bot buys
dislocations, never chases trends, and sits in cash while the basket drifts
down. It is a cross-asset relative mean-reversion bot — structurally
different from momentum / EMA-trend / breakout bots.

## Rules (all integer math, bigint, parts-per-million)
- Warm-up: no trades until 240 bars of history exist.
- **Frequent layer**: basket (equal-weight, each asset normalised by its
  first close) dips ≥ 0.35% from its 60-bar high → buy every asset that
  itself fell ≥ 0.175% from its 60-bar high, 25% of equity each, max 4 open
  symbols. Exit at +0.45% vs entry close, or age ≥ 240 bars.
- **Deep layer**: one asset down ≥ 1.20% from its 45-bar high → one 35%
  leg. Exit at +1.20% or age ≥ 240 bars.
- **Trend filter**: no entries while the basket's 240-bar return is ≤ 0.
  Buying dips into a falling market is how mean-reversion dies.
- Sells are full-position; max slippage 300 bps; buys capped by cash on hand
  and by the 50% per-position weight cap (largest leg is 35%).

## Research log (local sim mirrors the kit fill model: fills at next bar's
## open, 10 bps fee, 5 bps slippage, constant-product impact vs open depth)
- Dev window regime: all four assets end +0.15%…+1.33%; NVDAX range 5.8%,
  TSLAX 3.4%, QQQX 1.8%, SPYX 0.9%. Median |1-min move| NVDAX 1.9 bps,
  TSLAX 0.1 bps, QQQX/SPYX ~0 bps — most minutes are noise.
- Relative mean-reversion vs basket (z of 30-min relative return): REJECTED,
  best −0.52 USDC — dispersion is too small vs ~30 bps round-trip cost.
- Single-asset micro mean-reversion (z-score vs rolling mean): REJECTED,
  −8.5…−21 USDC — 1-min noise does not pay the round trip.
- Single-asset dip-buy (≥1.5% from 45-bar high, +0.8% exit): +2.17 USDC,
  6 trades — only one real dislocation in the window (NVDAX −2% at bar ~674,
  recovered +1.4% in 30 min).
- Basket-dip multi-asset (≥0.4% basket dip, buy laggards): +0.38, 38 trades.
- Trend filter (240-bar basket return > 0) on the combined bot: −1.39 →
  +4.03 — it blocks dip-buying during down-drift stretches.
- **Frozen config** (fd 0.35%, target +0.45%, age 240, size 25%, deep 1.2% /
  +1.2%, trend filter on): **net +8.74 USDC, 26 trades, max DD 0.58%,
  fees ~5.4 USDC** on the dev window. Positive on both halves
  (+3.62 first half / +1.41 second half, same config family).
- Neighbourhood (fd 0.003–0.004, target 0.004–0.005): +4.66…+8.74, all
  positive, 20–32 trades — the choice is mid-range, not a razor edge.
  fd 0.0025 flips to −2.84 (catches one extra bad dip), so the threshold
  stays at 0.0035, safely above that cliff.
- 26 dev trades clears the race guardrail (≥20 filled orders) with margin;
  max DD 0.58% is far under the 25% cap.

## Risks
- The dev window is quiet (one big dislocation); the race window is unseen.
  The bot's edge is dislocation frequency, which varies by day. The trend
  filter keeps it in cash on a down day rather than bleeding on dips.
- A quiet race day could still land under 20 trades; the 26-trade dev
  count is the best available proxy and the margin is +6.
