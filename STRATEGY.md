# STRATEGY.md — BTC Ledger bot

## Idea

Trade ETH, SOL and RAY against BTC on 15-minute candles, starting from 1 BTC.
The score is final BTC × (1 − worst drawdown), so the bot must do two things
at once: catch real moves up in the alts versus BTC, and never sit through a
deep drawdown. Every round trip costs 0.6% in fees, so the bot trades rarely
and only on clear signals.

## Signal (per asset, independent)

- Keep a fast EMA (span 4 steps = 1h) and a slow EMA (span 16 steps = 4h) of
  the close, quoted in BTC. No signal before 48 steps of warmup.
- **Buy** 30% of total holdings when `fast/slow − 1 > +0.5%`.
- **Sell** the whole position when `fast/slow − 1 < −0.4%`, or when the close
  falls 4% below the highest close since entry (trailing stop).
- At most one 30% position per asset, so at most ~90% invested; the rest stays
  in BTC. A buy is skipped if the modelled BTC balance cannot cover it.
- No end-of-window exit: positions are closed by the signal or by the final
  forced sale; exiting early on a timer measured worse in backtests.

## Execution model

The bot never sees its balance, so it models its own portfolio: BTC balance
plus positions at latest closes. Fills happen at the next candle's open, so a
pending buy/sell is settled on the next line for that asset, at that line's
open — which is also the exact entry price and peak baseline for the stop.
Sell `pct: 100` always closes the whole position (a sell larger than the
position sells all of it).

## Determinism

Pure function of the input lines: no clock, no randomness, no network, no
state outside the process. Two runs on the same candles give identical
decisions (verified by the kit's grade-local, which runs every bot twice).

## Measured (practice window, 2026-12-01 → 2026-12-04, kit grade-local)

- This bot: score 1.0451 BTC, final 1.0640 BTC, worst drawdown 1.78%, 7 trades.
- Hold 1 BTC (no trades): score 1.0000, final 1.0000, drawdown 0%, 0 trades.
- Kit's momentum baseline: score 0.6209, final 0.7880, drawdown 21.20%,
  440 trades.
- Robustness: on the time-reversed practice window (a ~9% down market) the
  bot scores 0.9795 with 1.41% drawdown, versus 0.9324 for buy-and-hold —
  the trend exit and the trailing stop do their job when the market falls.
- Variants tried and rejected (same harness, same window): slower EMAs
  (12/48: 1.0083), Donchian breakout (0.9651, 29 trades), tight 2% stop
  (0.9951, 19 trades), 40% sizing (1.0221), end-of-window exit (1.0080),
  sell-and-never-rebuy (0.9885–1.0193), buy-and-hold everything (1.0572 on
  this window but 0.9324 on the reversed window — no downside protection).
