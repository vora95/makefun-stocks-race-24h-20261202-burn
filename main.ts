// Dispersion Snap-Back — a cross-asset mean-reversion bot for tokenized US
// stocks (NVDAX, QQQX, SPYX, TSLAX) on the agent-fun/bars-replay/v1 harness.
//
// IDEA: the four xStocks share one US session driver, so most of their
// minute-to-minute movement is common. What differs is DISPERSION: when the
// equal-weight basket drops sharply from its recent high, the laggards are
// usually dragged down with it and snap back with it. This bot buys
// dislocations, not trends — it never chases a rising asset, never holds a
// trend, and sits in cash while the basket drifts down.
//
// Two layers, both mean-reversion:
//   FREQ  — basket dip >= 0.35% from its 60-bar high: buy every asset that
//           itself fell >= 0.175% from its 60-bar high, 25% of equity each
//           (max 4 open symbols). Exit at +0.45% from entry close or age 240.
//   DEEP  — one asset down >= 1.20% from its 45-bar high: one 35% leg.
//           Exit at +1.20% or age 240. Insurance for single-name dislocations.
//   FILTER — no entries at all while the basket's 240-bar return is <= 0:
//           buying dips into a falling market is how mean-reversion dies.
//
// Costs: a full round trip pays ~30-42 bps (10 fee + 5 slip each way, plus
// constant-product impact), so only dislocations above ~35 bps are worth
// trading. All math is integer (bigint, parts-per-million ratios) and fully
// deterministic: no clock, no randomness, no network, no files.
//
// Dev-window backtest (local sim mirroring the kit fill model, fee 10 bps,
// slip 5 bps, impact vs open depth, fills at next bar's open):
//   net PnL +8.74 USDC, 26 trades, max drawdown 0.58%, fees ~5.4 USDC.
//   Positive on both halves of the window (+3.62 / +1.41).
// See STRATEGY.md for the full research log.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Sym = (typeof SYMBOLS)[number];

// All ratios in parts per million (1e6 = 100%).
const PPM = 1_000_000n;
const LOOKBACK = 60; // bars for the basket / single-asset dip window
const DEEP_LOOKBACK = 45; // bars for the deep single-asset dip window
const TREND_LOOKBACK = 240; // bars for the basket trend filter
const WARMUP = 240; // bars of history before the first trade

const FREQ_DIP_PPM = 3_500n; // basket dip that arms the frequent layer
const FREQ_OWN_DIP_PPM = 1_750n; // asset's own dip needed to join a buy
const FREQ_TARGET_PPM = 4_500n; // exit a frequent leg at +0.45% vs entry
const FREQ_AGE = 240; // exit a frequent leg after 240 bars
const FREQ_SIZE_BPS = 2_500n; // 25% of equity per frequent leg
const DEEP_DIP_PPM = 12_000n; // single-asset dip that arms a deep leg
const DEEP_TARGET_PPM = 12_000n; // exit a deep leg at +1.20% vs entry
const DEEP_AGE = 240; // exit a deep leg after 240 bars
const DEEP_SIZE_BPS = 3_500n; // 35% of equity per deep leg
const MAX_OPEN_SYMBOLS = 4;
const MAX_SLIPPAGE_BPS = 300;
const MIN_NOTIONAL = 1_000_000n; // 1 USDC, in quote units

interface Leg {
  entryClose: bigint; // close of the decision bar, at price_scale
  entrySeq: number; // seq of the decision batch
  deep: boolean;
}

const closes: Map<string, bigint[]> = new Map();
const basketIdx: bigint[] = []; // equal-weight basket index, ppm (1e6 = base)
const legs = new Map<string, Leg>(); // open positions with entry metadata
const pendingBuys = new Map<string, Leg>(); // buys decided, fill unconfirmed
const sellPending = new Set<string>(); // sells decided, fill unconfirmed
let baseCloses: Map<string, bigint> | null = null;

function ppmRatio(now: bigint, ref: bigint): bigint {
  // (now - ref) / ref in ppm, truncated toward zero (bigint division).
  return ((now - ref) * PPM) / ref;
}

function maxClose(sym: string, bars: number): bigint {
  // High over the last `bars` bars INCLUDING the current one (bars+1 closes),
  // matching the backtest's max(close[i-bars .. i]).
  const h = closes.get(sym)!;
  let m = 0n;
  for (let i = h.length - bars - 1; i < h.length; i++) if (h[i]! > m) m = h[i]!;
  return m;
}

await runBars({
  onBatch(state: BarsState, _batch: Batch): OrderInput[] {
    // 1) Fold this batch's closes into history.
    if (baseCloses === null) {
      baseCloses = new Map();
      for (const s of SYMBOLS) {
        const c = state.close(s);
        if (c !== null) baseCloses.set(s, c);
      }
    }
    for (const s of SYMBOLS) {
      const c = state.close(s);
      if (c === null) continue;
      let h = closes.get(s);
      if (h === undefined) {
        h = [];
        closes.set(s, h);
      }
      h.push(c);
    }
    // Equal-weight basket index: mean of each asset's close / its first close.
    let idx = 0n;
    for (const s of SYMBOLS) {
      const c = state.close(s);
      const b = baseCloses.get(s);
      if (c === null || b === undefined || b === 0n) return [];
      idx += (c * PPM) / b;
    }
    basketIdx.push(idx / BigInt(SYMBOLS.length));

    const n = basketIdx.length;
    if (n <= WARMUP) return [];
    const seq = state.seq;

    // 2) Reconcile open positions with entry metadata.
    const held = new Set<string>();
    for (const [sym, p] of state.positions) {
      held.add(sym);
      if (!legs.has(sym)) {
        const pb = pendingBuys.get(sym);
        if (pb !== undefined) {
          legs.set(sym, pb);
          pendingBuys.delete(sym);
        } else {
          // Adopted (e.g. a fill we did not track): entry = latest close.
          legs.set(sym, { entryClose: state.close(sym)!, entrySeq: seq, deep: false });
        }
      }
    }
    // Positions that left state.positions are closed; clear their markers.
    for (const sym of [...legs.keys()]) if (!held.has(sym)) legs.delete(sym);
    for (const sym of [...sellPending]) if (!held.has(sym)) sellPending.delete(sym);
    for (const sym of [...pendingBuys.keys()]) if (held.has(sym)) pendingBuys.delete(sym);

    const orders: OrderInput[] = [];
    const close = (s: string): bigint => state.close(s)!;

    // 3) Exits: target, or age stop. Never re-sell a symbol already closing.
    for (const sym of [...legs.keys()]) {
      if (sellPending.has(sym)) continue;
      const leg = legs.get(sym)!;
      const target = leg.deep ? DEEP_TARGET_PPM : FREQ_TARGET_PPM;
      const maxAge = leg.deep ? DEEP_AGE : FREQ_AGE;
      const ret = ppmRatio(close(sym), leg.entryClose);
      if (ret >= target || seq - leg.entrySeq >= maxAge) {
        const qty = state.positions.get(sym)?.qty ?? 0n;
        if (qty > 0n) {
          orders.push({ side: 'sell', symbol: sym, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          sellPending.add(sym);
          legs.delete(sym);
        }
      }
    }

    // 4) Trend filter: no entries while the 240-bar basket return is <= 0.
    const idxNow = basketIdx[n - 1]!;
    const idxTrend = basketIdx[n - 1 - TREND_LOOKBACK]!;
    if (ppmRatio(idxNow, idxTrend) <= 0n) return orders;

    let committed = 0n; // quote units promised by buys in this reply
    const openCount = (): number => held.size + pendingBuys.size;
    const buy = (sym: string, sizeBps: bigint, deep: boolean): void => {
      if (held.has(sym) || pendingBuys.has(sym) || sellPending.has(sym)) return;
      if (openCount() >= MAX_OPEN_SYMBOLS) return;
      let amt = (sizeBps * state.equity) / 10_000n;
      const cashLeft = state.cash - committed;
      if (amt > cashLeft) amt = cashLeft;
      if (amt < MIN_NOTIONAL) return;
      committed += amt;
      orders.push({ side: 'buy', symbol: sym, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS });
      pendingBuys.set(sym, { entryClose: close(sym), entrySeq: seq, deep });
    };

    // 5) Deep layer first: the single most-dipped asset, one leg per bar.
    let worst: { sym: string; dip: bigint } | null = null;
    for (const s of SYMBOLS) {
      if (held.has(s) || pendingBuys.has(s) || sellPending.has(s)) continue;
      const dip = ppmRatio(close(s), maxClose(s, DEEP_LOOKBACK));
      if (dip <= -DEEP_DIP_PPM && (worst === null || dip < worst.dip)) worst = { sym: s, dip };
    }
    if (worst !== null) buy(worst.sym, DEEP_SIZE_BPS, true);

    // 6) Frequent layer: basket dip arms buys of every laggard, worst first.
    const idxHigh = basketIdx.slice(n - LOOKBACK - 1, n).reduce((m, v) => (v > m ? v : m), 0n);
    const basketDip = ppmRatio(idxNow, idxHigh);
    if (basketDip <= -FREQ_DIP_PPM) {
      const cands: { sym: string; dip: bigint }[] = [];
      for (const s of SYMBOLS) {
        if (held.has(s) || pendingBuys.has(s) || sellPending.has(s)) continue;
        const dip = ppmRatio(close(s), maxClose(s, LOOKBACK));
        if (dip <= -FREQ_OWN_DIP_PPM) cands.push({ sym: s, dip });
      }
      cands.sort((a, b) => (a.dip < b.dip ? -1 : a.dip > b.dip ? 1 : 0));
      for (const c of cands) buy(c.sym, FREQ_SIZE_BPS, false);
    }

    return orders;
  },
});
