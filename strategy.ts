// Dawn Patrol: an early-bird basket bot for the pump.fun bonding-curve replay
// (agent-fun/replay/v2: hello, then one batch per slot, one reply of orders per batch).
//
// Thesis, from the dev window's own data: of ~1,100 traded coins only ~5% ever
// run 5x or more, while ~35 complete the curve at 12-14x their first-trade price
// and the median coin peaks at barely 1.15x. Buying late momentum or pyramiding
// into size loses money on this tape (the house momentum pilot lost 96% of
// capital on the dev window). The only paying shape is asymmetric: buy many
// coins very early and very small, cut every loser fast, and let the rare
// runner ride to completion on a loose trailing stop — banking a slice early
// caps the winners, so there is no take-profit at all.
//
// Rules of the game, as the bot sees them:
//  - A buy in one reply may spend at most 1% of the coin's real SOL reserve
//    (state.maxBuyLamports), and a round trip only counts toward the 20-coin
//    guardrail when the buy is at least 0.01 SOL, so the first buy waits until
//    real SOL >= 1. At that point the price is still only a few percent above
//    the create price: the curve is cheap early and expensive late.
//  - Orders decided on the batch for slot s fill at s + latency (2 slots), so
//    every decision is made on reserves that are already 2 slots stale. Buys
//    and sells both go out with wide slippage (10000 bps): on this tape a
//    refused fill costs more than a slipped one.
//  - Each order pays base + priority tx fees (~0.000105 SOL) plus ~1.25% curve
//    fees (95 bps protocol + 30 bps creator), so a round trip costs ~3.5% of
//    stake before price moves. Stakes below 0.01 SOL are not worth the fees
//    and do not count for the guardrail; stakes above 0.06 SOL per coin let a
//    handful of losers eat the book.
//  - The replay closes a position when its curve completes and flattens what is
//    left at the end of the data, so a held runner is never stranded.
//
// Entry (first buy, 0.02 SOL): a coin created within the last 120 slots whose
// opening tape shows real demand: at least 3 trades from at least 3 distinct
// non-creator buyers with net inflow positive, and no single non-creator
// buyer holding more than 60% of the buy SOL. Entry must be early: the v3
// experiment waited for 10 buys / 8 buyers before entering and bought the
// same coins after their first pump, which turned winners into losers — on
// this tape the cheap price at creation matters more than the extra
// confirmation. Real SOL must be >= 1 so the 0.01 SOL minimum buy fits the
// 1% cap. At most 2 entries per coin, with a 300-slot cooldown after an
// exit.
//
// Adds (up to 2 x 0.02 SOL, 0.06 SOL per coin total): only while the price is
// at least 10% above the last buy's decision price, net flow over the last 30
// slots is positive, and the coin is younger than 300 slots. Adds go to
// strength, never to weakness.
//
// Exits (checked every batch, sells first, whole position unless noted):
//  - hard stop: close value below 80% of cost (fees make it ~-23% net);
//  - no take-profit: banking a third at 250% of cost capped every winner on
//    the dev window (-0.048 SOL with TP1, +0.128 without). The trailing stop
//    banks winners instead, and it must measure from the live peak: a partial
//    sale that drops the value by a third would trip the trail at once;
//  - trailing stop: once the close value reaches 200% of cost, sell the rest
//    on a 35% fall from its peak value (pump coins retrace hard; a tight
//    trail shakes out of every runner);
//  - stale: no trade on the coin in 600 slots. REMOVED after testing: on
//    this tape gaps of 600+ slots between trades are normal (the median coin
//    has 14 trades in its whole life), so the exit churned through 572 coins
//    at -2.18 SOL. A quiet coin is not a dead coin; patience pays here.
//  - completion ride: once real SOL passes 20 the time exit is suspended —
//    a curve still accumulating is alive, however old the position is;
//  - time exit: after 2500 slots held and still below 120% of cost, sell —
//    every 5x+ peak on the dev window lands within ~1450 slots of creation,
//    so a position that has not run by then is not going to;
//  - any single sell of >= 5 SOL: sell at once;
//  - fade: net flow over the last 60 slots below -1 SOL, but only while the
//    position is under water — a winner pulling back is the trailing stop's
//    job, not the fade's.
// A position is sold whole in one order; there are no partial sells.
//
// Cash: never let free cash fall below 0.5 SOL, so exits are always payable.
// At most 5 open positions (the hello caps), and the bot never re-buys a coin
// it already holds or has an order pending on.
//
// Deterministic by construction: no clock, no environment, no randomness; all
// iteration is over insertion-ordered maps fed by the batch stream, and every
// decision is a pure function of the batches seen so far. The two executions
// the grader runs therefore produce byte-identical action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;
const CURVE_FEE = 0.0125; // protocol 95 bps + creator 30 bps (fallback, per hello.fees)
const BPS = 10_000;

export interface Params {
  /** First buy per coin (SOL). Must clear the 0.01 SOL guardrail minimum. */
  firstBuySol: number;
  /** Size of each add-on buy (SOL). */
  addSol: number;
  /** Most adds after the first buy. */
  maxAdds: number;
  /** Most SOL at cost in one coin (first buy + adds). */
  maxPerCoinSol: number;
  /** Youngest age (slots since CreateEvent) a first buy may be decided at. */
  maxEntryAge: number;
  /** Real SOL a curve must hold before a first buy (so the 1% cap fits 0.01 SOL). */
  minRealSol: number;
  /** Trades seen before a first buy. */
  minTrades: number;
  /** Buy trades seen before a first buy. */
  minBuys: number;
  /** Distinct non-creator buyers seen before a first buy. */
  minBuyers: number;
  /** Net buy SOL (buys minus sells) seen before a first buy. */
  minNetSol: number;
  /** A tape this hot (buys / buyers) earns the larger first buy. */
  strongBuys: number;
  strongBuyers: number;
  /** First buy on a strong tape (SOL). */
  strongFirstBuySol: number;
  /** Creator's own buys in total before entry, at most (SOL). */
  maxDevBuySol: number;
  /** Largest single non-creator buyer's share of buy SOL, at most. */
  maxBuyerShare: number;
  /** Add only while price is at least this far above the last buy (fraction). */
  addStep: number;
  /** Add only while the coin is younger than this (slots). */
  addMaxAge: number;
  /** Add only while net flow over this window (slots) is positive. */
  addFlowWindow: number;
  /** Sell all below this share of cost. */
  stopLoss: number;
  /** At this multiple of cost, sell tpPart of the position. */
  tp1: number;
  /** Share of the position sold at TP1. */
  tpPart: number;
  /** After TP1, sell the rest below this multiple of cost (breakeven). */
  postTpStop: number;
  /** Above this multiple of cost, arm the trailing stop. */
  trailArm: number;
  /** Trailing stop: sell on this fall from the peak close value. */
  trail: number;
  /** Real SOL above which time/fade exits are suspended (completion ride). */
  rideRealSol: number;
  /** Sell after this many slots held, unless above holdIfUp of cost. */
  maxHold: number;
  /** The time exit does not apply while the position is up at least this much. */
  holdIfUp: number;
  /** Sell an underwater position after this many slots (losers free the slot). */
  loserExit: number;
  /** Single recorded sell of at least this (SOL) exits the position at once. */
  bigSellSol: number;
  /** Fade window (slots) and net flow below which (SOL) the position exits. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Slippage on buys and sells (bps). */
  buySlipBps: number;
  sellSlipBps: number;
  /** Keep this much free cash (SOL) unspent. */
  cashReserveSol: number;
}

export const DEFAULT_PARAMS: Params = {
  firstBuySol: 0.02,
  addSol: 0.02,
  maxAdds: 2,
  maxPerCoinSol: 0.06,
  maxEntryAge: 120,
  minRealSol: 1,
  minTrades: 3,
  minBuys: 0,
  minBuyers: 3,
  minNetSol: 0,
  strongBuys: 1e9,
  strongBuyers: 1e9,
  strongFirstBuySol: 0.02,
  maxDevBuySol: 1e9,
  maxBuyerShare: 0.6,
  addStep: 0.1,
  addMaxAge: 300,
  addFlowWindow: 30,
  stopLoss: 0.8,
  tp1: 1e9, // no take-profit: banking a third at 2.5x capped every winner (dev: -0.048 SOL with TP1, +0.128 without). The trailing stop banks winners instead.
  tpPart: 1 / 3,
  postTpStop: 0.8,
  trailArm: 2.0,
  trail: 0.35,
  rideRealSol: 20,
  maxHold: 2500, // every 5x+ peak on the dev window lands within ~1450 slots of creation; a position still below 120% of cost at 2500 slots is not going to run
  holdIfUp: 0.2,
  loserExit: 6000, // not used: the dead-coin exit below frees slots instead
  bigSellSol: 5,
  fadeWindow: 60,
  fadeNetSol: -1,
  cooldown: 300,
  maxEntries: 2,
  buySlipBps: 10_000,
  sellSlipBps: 10_000,
  cashReserveSol: 0.5,
};

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Coin {
  mint: Pubkey;
  createdSlot: number;
  creator: Pubkey;
  /** Price (vq/vt) at creation, for the run-up check. */
  vq0: number;
  vt0: number;
  devBuySol: number;
  devSold: boolean;
  trades: number;
  buyTrades: number;
  buySol: number;
  sellSol: number;
  buyers: Map<string, number>;
  recent: Tick[];
  lastTradeSlot: number;
  entries: number;
  lastExitSlot: number;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  /** SOL spent on buys sent for this position (fees included, approx). */
  investedSol: number;
  adds: number;
  tookTp1: boolean;
  peakValueSol: number;
  lastBuyPrice: number;
  exiting: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint,
        createdSlot: -1,
        creator: '',
        vq0: 0,
        vt0: 0,
        devBuySol: 0,
        devSold: false,
        trades: 0,
        buyTrades: 0,
        buySol: 0,
        sellSol: 0,
        buyers: new Map(),
        recent: [],
        lastTradeSlot: -1,
        entries: 0,
        lastExitSlot: -1e12,
        done: false,
        complete: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Close value of `tokens` against (vq, vt) after curve fees and one tx fee. */
  const closeValueSol = (tokens: number, vq: number, vt: number, txSol: number): number => {
    if (tokens <= 0 || vt <= 0 || vq <= 0) return 0;
    return (tokens * vq) / (vt + tokens) * (1 - CURVE_FEE) - txSol;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (c: Coin, now: number, w: number): number => {
    let net = 0;
    for (let i = c.recent.length - 1; i >= 0; i--) {
      const t = c.recent[i]!;
      if (t.slot <= now - w) break;
      net += t.buy ? t.sol : -t.sol;
    }
    return net;
  };

  const entryOk = (c: Coin, now: number, realSol: number): boolean => {
    if (c.done || c.complete) return false;
    if (c.createdSlot < 0 || now - c.createdSlot > p.maxEntryAge) return false;
    if (realSol < p.minRealSol) return false;
    if (c.trades < p.minTrades) return false;
    if (c.buyTrades < p.minBuys) return false;
    if (c.buyers.size < p.minBuyers) return false;
    // No creator filter: on the dev window the two gradual completers whose
    // creator bought 3-18 SOL and sold early still completed the curve, so a
    // dev sale is not the rug signal it looks like. Only concentration matters.
    if (c.buySol - c.sellSol < p.minNetSol) return false;
    let top = 0;
    for (const v of c.buyers.values()) if (v > top) top = v;
    if (c.buySol > 0 && top > p.maxBuyerShare * c.buySol) return false;
    if (c.entries >= p.maxEntries) return false;
    if (now - c.lastExitSlot < p.cooldown) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;
      const cap = state.hello.caps.max_orders_per_batch;
      const orders: OrderInput[] = [];
      const traded = new Set<Pubkey>();
      const bigSell = new Set<Pubkey>();

      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.createdSlot = e.slot;
          c.creator = e.creator;
          c.vq0 = Number(e.virtual_quote_reserves);
          c.vt0 = Number(e.virtual_token_reserves);
          traded.add(e.mint);
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          c.trades++;
          c.lastTradeSlot = e.slot;
          if (e.is_buy) {
            c.buyTrades++;
            c.buySol += sol;
            if (e.user === c.creator) c.devBuySol += sol;
            else c.buyers.set(e.user, (c.buyers.get(e.user) ?? 0) + sol);
          } else {
            c.sellSol += sol;
            if (e.user === c.creator) c.devSold = true;
            else if (sol >= p.bigSellSol) bigSell.add(e.mint);
          }
          c.recent.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
          traded.add(e.mint);
        } else {
          const c = coinOf(e.mint);
          c.complete = true;
          traded.add(e.mint);
        }
      }
      // Prune each traded coin's tape to the windows the strategy reads.
      const keep = Math.max(p.fadeWindow, p.addFlowWindow) + 5;
      for (const mint of traded) {
        const c = coins.get(mint)!;
        let cut = 0;
        while (cut < c.recent.length && c.recent[cut]!.slot <= now - keep) cut++;
        if (cut > 0) c.recent.splice(0, cut);
      }

      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const m = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') m.buy = true;
        else m.sell = true;
        pendingByMint.set(po.order.mint, m);
      }
      /** Mints a sell went out for on this batch: never add to them in the same reply. */
      const soldThisBatch = new Set<Pubkey>();

      // ---- Exits first: sells take priority over new entries. ----
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const c = coinOf(mint);
            if (h.investedSol > 0) c.lastExitSlot = now;
          }
          continue;
        }
        if (curve === undefined || curve.complete) continue;
        const pend = pendingByMint.get(mint);
        if (pend?.sell) continue; // a sell is already in flight
        const tokens = Number(pos.token_amount);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        const vq = Number(curve.virtual_quote_reserves);
        const vt = Number(curve.virtual_token_reserves);
        const value = closeValueSol(tokens, vq, vt, txSol);
        if (value > h.peakValueSol) h.peakValueSol = value;
        const realSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const riding = realSol >= p.rideRealSol;
        const c = coinOf(mint);

        let sellAll = false;
        let sellPart = 0;
        if (value < cost * p.stopLoss) sellAll = true;
        else if (!h.tookTp1 && value >= cost * p.tp1) {
          sellPart = p.tpPart;
          h.tookTp1 = true;
        } else if (h.tookTp1 && value < cost * p.postTpStop) sellAll = true;
        else if (h.peakValueSol >= cost * p.trailArm && value < h.peakValueSol * (1 - p.trail)) sellAll = true;
        if (!sellAll && sellPart === 0 && !riding) {
          if (now - h.openedSlot > p.maxHold && value < cost * (1 + p.holdIfUp)) sellAll = true;
          else if (bigSell.has(mint)) sellAll = true;
          // Fade out only a loser: a winner pulling back on light flow is the
          // trailing stop's job, not the fade's.
          else if (value < cost && flow(c, now, p.fadeWindow) < p.fadeNetSol) sellAll = true;
        }
        if (sellAll) {
          if (orders.length >= cap) break;
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
          h.exiting = true;
          soldThisBatch.add(mint);
        } else if (sellPart > 0) {
          if (orders.length >= cap) break;
          const part = BigInt(Math.floor(tokens * sellPart));
          if (part > 0n) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: p.sellSlipBps });
            soldThisBatch.add(mint);
          }
        }
      }

      // ---- Adds: pyramid into strength only. ----
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      for (const [mint, h] of held) {
        if (orders.length >= cap) break;
        if (h.exiting || soldThisBatch.has(mint) || h.adds >= p.maxAdds) continue;
        if (h.investedSol >= p.maxPerCoinSol - 0.001) continue;
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint)) continue;
        const c = coins.get(mint);
        if (c === undefined) continue;
        if (now - c.createdSlot > p.addMaxAge) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        if (price < h.lastBuyPrice * (1 + p.addStep)) continue;
        if (flow(c, now, p.addFlowWindow) <= 0) continue;
        const capLamports = state.maxBuyLamports(mint);
        let amount = Math.min(p.addSol, p.maxPerCoinSol - h.investedSol, Number(capLamports) / LAMPORTS);
        if (amount > free - txSol - p.cashReserveSol) amount = free - txSol - p.cashReserveSol;
        if (amount < 0.01) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        free -= amount + txSol;
        h.investedSol += amount;
        h.adds++;
        h.lastBuyPrice = price;
      }

      // ---- New entries: one first buy per coin, in batch order. ----
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap) break;
        if (slotsLeft <= 0) break;
        if (held.has(mint) || pendingByMint.has(mint)) continue;
        const c = coins.get(mint)!;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const realSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (!entryOk(c, now, realSol)) continue;
        const capLamports = state.maxBuyLamports(mint);
        // A hot opening tape earns the larger first buy: the dev window's
        // gradual completers all showed 25+ buys from 20+ distinct wallets
        // in their first two minutes.
        const strong = c.buyTrades >= p.strongBuys && c.buyers.size >= p.strongBuyers;
        const first = strong ? p.strongFirstBuySol : p.firstBuySol;
        let amount = Math.min(first, Number(capLamports) / LAMPORTS);
        if (amount > free - txSol - p.cashReserveSol) amount = free - txSol - p.cashReserveSol;
        if (amount < 0.01) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        free -= amount + txSol;
        slotsLeft--;
        held.set(mint, {
          openedSlot: now,
          investedSol: amount,
          adds: 0,
          tookTp1: false,
          peakValueSol: 0,
          lastBuyPrice: price,
          exiting: false,
        });
        c.entries++;
      }

      return orders;
    },
  };
}
