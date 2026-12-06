// BTC Ledger bot — fast EMA trend-following with trailing stop.
// Reads 15-minute candles quoted in BTC, one JSON line per asset on stdin,
// answers each line with exactly one JSON decision on stdout.
// Deterministic: pure function of the lines seen, no clock, no randomness.
//
// Per asset we track a fast/slow EMA pair of the close (1h / 4h). We go long
// 30% of total holdings when the fast EMA is clearly above the slow EMA,
// and exit the whole position when the trend turns down or the price falls
// 4% from its peak since entry. Fills happen at the next candle's open, so
// a pending buy/sell is settled on the next line for that asset, at that
// line's open. Few trades on purpose: each round trip costs 0.6% in fees,
// and the score multiplies final BTC by (1 - worst drawdown), so avoiding
// whipsaws and deep drawdowns matters as much as catching the move.
import * as readline from "node:readline";

const FAST = 4; // EMA span in steps (1h)
const SLOW = 16; // EMA span in steps (4h)
const WARMUP = 48; // steps before signals are trusted
const BUY_THRESH = 0.005; // fast/slow - 1 must exceed this to buy
const SELL_THRESH = -0.004; // fast/slow - 1 below this to sell
const STOP_PCT = 0.04; // trailing stop: sell 4% below peak since entry
const BUY_PCT = 30; // percent of total holdings per buy
const END_EXIT_STEPS = 0; // 0 = hold to the end; else sell all this many steps early
const TOTAL_STEPS = 288;

const FEE = 0.997; // 0.3% fee kept factor
const P = 1e12; // pBTC per BTC, and 1e-12 units per whole unit

type AssetState = {
  closes: number[]; // closes seen, for warmup counting
  emaFast: number;
  emaSlow: number;
  lastClose: number;
  qty: number; // position in 1e-12 units
  balance: number; // shared BTC balance is tracked globally, see below
  state: "flat" | "pendingBuy" | "long" | "pendingSell";
  entry: number; // fill price of the current position (next open after buy)
  peak: number; // highest close since entry
  pendingSpend: number; // pBTC committed by a pending buy
  firstT: number; // t of the first line seen for this asset
  step: number; // current step index
};

const assets = new Map<string, AssetState>();
let balance = 1e12; // BTC balance in pBTC (model of our own portfolio)
let pendingSpendTotal = 0;

function getAsset(name: string): AssetState {
  let a = assets.get(name);
  if (!a) {
    a = {
      closes: [],
      emaFast: 0,
      emaSlow: 0,
      lastClose: 0,
      qty: 0,
      balance: 0,
      state: "flat",
      entry: 0,
      peak: 0,
      pendingSpend: 0,
      firstT: 0,
      step: 0,
    };
    assets.set(name, a);
  }
  return a;
}

// Total holdings E: BTC balance + positions at latest closes.
function totalHoldings(): number {
  let e = balance;
  for (const a of assets.values()) {
    if (a.qty > 0 && a.lastClose > 0) e += (a.qty * a.lastClose) / P;
  }
  return e;
}

function decide(line: string): string {
  let msg: { asset: string; t: number; open: string; close: string };
  try {
    msg = JSON.parse(line);
  } catch {
    return '{"action":"hold"}';
  }
  const asset = msg.asset;
  const open = Number(msg.open);
  const close = Number(msg.close);
  if (!asset || !(open > 0) || !(close > 0)) return '{"action":"hold"}';

  const a = getAsset(asset);
  if (a.firstT === 0) a.firstT = msg.t;
  a.step = Math.round((msg.t - a.firstT) / 900000);
  a.lastClose = close;

  // Settle pending fills at this line's open (fills happen at next open).
  if (a.state === "pendingBuy") {
    a.qty += ((a.pendingSpend * FEE * P) / open);
    balance -= a.pendingSpend;
    pendingSpendTotal -= a.pendingSpend;
    a.pendingSpend = 0;
    a.entry = open;
    a.peak = open;
    a.state = "long";
  } else if (a.state === "pendingSell") {
    balance += ((a.qty * open) / P) * FEE;
    a.qty = 0;
    a.state = "flat";
  }

  // Update EMAs on the close.
  a.closes.push(close);
  if (a.closes.length === 1) {
    a.emaFast = close;
    a.emaSlow = close;
  } else {
    const kf = 2 / (FAST + 1);
    const ks = 2 / (SLOW + 1);
    a.emaFast += kf * (close - a.emaFast);
    a.emaSlow += ks * (close - a.emaSlow);
  }

  if (a.state === "long") {
    if (close > a.peak) a.peak = close;
  }

  // End-of-window exit: get out while orders can still fill.
  const stepsLeft = TOTAL_STEPS - 1 - a.step;
  if (END_EXIT_STEPS > 0 && stepsLeft <= END_EXIT_STEPS && a.state === "long") {
    a.state = "pendingSell";
    return '{"action":"sell","pct":100}';
  }

  if (a.closes.length < WARMUP) return '{"action":"hold"}';

  const trend = a.emaFast / a.emaSlow - 1;

  if (a.state === "long") {
    // Trailing stop first: protect the downside, it also caps drawdown.
    if (close < a.peak * (1 - STOP_PCT)) {
      a.state = "pendingSell";
      return '{"action":"sell","pct":100}';
    }
    if (trend < SELL_THRESH) {
      a.state = "pendingSell";
      return '{"action":"sell","pct":100}';
    }
    return '{"action":"hold"}';
  }

  if (a.state === "flat") {
    if (trend > BUY_THRESH) {
      const e = totalHoldings();
      const spend = (e * BUY_PCT) / 100;
      // Only buy if the BTC balance covers this spend plus other pending buys.
      if (balance - pendingSpendTotal >= spend) {
        a.pendingSpend = spend;
        pendingSpendTotal += spend;
        a.state = "pendingBuy";
        return `{"action":"buy","pct":${BUY_PCT}}`;
      }
    }
    return '{"action":"hold"}';
  }

  return '{"action":"hold"}';
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line: string) => {
  process.stdout.write(decide(line) + "\n");
});
