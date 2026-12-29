# optlab sim

Pick a call or put straight from the live option chain, then pull levers and play out what-if scenarios to see what happens to it.

1. **Type a ticker** and press LOAD. The chain comes from Tastytrade, live, once you've set up a login (below); otherwise from CBOE, 15 minutes delayed.
2. **Pick an expiration, calls or puts, and a strike.** Each row shows what one contract costs, how much it moves per $1 in the stock, and how much traded today. Set a budget to dim what you can't afford.
3. **Pull the levers:** stock price, days from now, volatility and volume. The P&L updates as you drag.
4. **Read the chart:** candles with volume and the time-of-day RVOL underneath (the RVOL button turns that pane off and on). Scroll or pinch to zoom, drag to pan, hover for a day's values. Pick a RANGE (1M to 5Y): it sets how far back the chart shows and how far back support and resistance are found. Toggle VWAP + S&D ZONES (the 20-bar VWAP in teal, supply zones in red and demand zones in green: solid while they stand,
   dashed once broken), S-VWAP, FRVP, EMA 9/21 and SMA 50/200 lines.
   The cards beside it read the signal board on the tab's timeframe: VWAP, EMA 9, VOLUME and STRUCTURE (where price
   is against its levels, zones and value area, and the latest behaviour there; see Structure below). The TREND card
   is UPTREND when VWAP, S-VWAP and EMA 9 all point up (daily and weekly have no S-VWAP: the other two), DOWNTREND
   when they all point down, otherwise MIXED. The same cards read the simulated bars as a scenario plays,
   and the events under the chart are those indicators firing (VWAP, EMA 9 and S-VWAP crosses, ±2σ stretches, breaks out
   of the value area, new zones).
   **Support and resistance follow the timeframe:** a 15-minute chart has its own levels, different from the 30-minute
   or 1-hour chart's (swing highs and lows on that timeframe's own candles, over its RANGE). A level that another
   timeframe has too (5m, 15m, 30m, 1h or daily) is marked ★ SHARED: a gold band behind the line on the chart, "★ ALSO
   15M · 1H" beside it, and a star on its chip. Shared means both are real levels (touched 2 or more times on each
   chart) within 0.15% of each other; looser rules starred half of all prices, which meant nothing. In the backtest
   shared levels broke about as often as the rest, so the star says the charts agree on the level, not that it holds.
   **DAY LEVELS and WEEK LEVELS** (chart toggles, off at first) put the daily and weekly chart's support and resistance
   on a shorter chart: long purple dashes for daily, heavier white ones for weekly, named with how far they are and how
   many of this chart's own levels are in the way ("WEEK RES 716.6 +1.6% · 4 in the way", or "clear path"). One that is
   off the visible chart is pinned to its top or bottom edge with the same line. A daily and weekly level at the same
   price shows once, as WEEK+DAY. Under the level chips, LONG-TERM LEVELS lists them around ▶ NOW: price, distance,
   distance in daily ranges (daily ATR: 1.0× is a typical day's move), how many of this chart's levels are in the way,
   and ◆ when this chart has a level there too. Daily levels come from the last 6 months of daily candles, weekly from
   the last 2 years; the toggle hides itself on a chart that is already daily (or weekly).
   **The level read** sits above the TREND cards (and in the deck once a contract is picked), and under each ticker on
   the signal board (LEVELS ON picks the timeframe there): one note about what price is doing at that timeframe's
   support and resistance. What price does at them is watched on the next finer candles (1h levels on 30m, 30m on 15m,
   15m on 5m, 5m on 1m, daily on 1h) over their last 8. It says one of TESTING SUPPORT, SUPPORT BROKE, SUPPORT BOUNCE,
   TESTING RESISTANCE, RESISTANCE BROKEN or RESISTANCE BREAK FAILED (or BETWEEN LEVELS, with the nearest of each). A
   break says CONFIRMED 1H (or 15M, 30M...) once a finished candle of the levels' own timeframe closes beyond it, and
   30M ONLY (the finer one) until then. A test (or the nearest level, between them) gets a chance of breaking, with
   the reasons for and against. Those odds are deliberately modest: checked walk-forward
   (`node scripts/level_backtest.mjs --tf 1h` with optlab running), tests broke 41-51% of the time depending on the
   timeframe, and the few things that moved that (price already outside the value area, a quiet session, the 1-hour
   trend pointing away) moved it by 5-10 points on 30m and 1h levels and not at all on 15m. So the chance stays between
   25% and 75%, read as LEANS BREAK, ABOUT EVEN or LEANS HOLD. The trend that leads is always 30m-1h; the 1-15 minute
   lines are only a check: when they lean the other way the note calls it a pullback (or a bounce) until the 30-minute
   bars turn too. Each new level event goes in the alert log (filter LEVELS) and pops a toast.
5. **Hit a what-if:** resistance breaks, rejected at resistance, support breaks, bounce off support, volume spike up or down, chop, IV crush. Press PLAY to watch one roll of it, or REROLL for another. The band shows where 8 of 10 rolls land, and the odds show how 300 rolls of that scenario end.

**Timeframes:** each tab's chart can run on 1-minute, 5-minute, 15-minute, 30-minute, 1-hour, daily or weekly candles. Indicators, the trend read and the support and resistance levels follow the timeframe, and on an intraday one a scenario plays out over hours. The market monitor has the same choice, so every watched symbol can show its weekly or intraday trend.

**Volume:** every ticker shows VOL 1.8× in its tab header, on the market monitor and in the dock: today's volume against
what that stock normally trades by this time of day (the median of its last 10 sessions at each 5-minute slot, so a busy
open doesn't read as heavy and a quiet lunch doesn't read as dead). QUIET under 0.7×, NORMAL to 1.3×, BUSY to 2×, HEAVY
above. "15m 3.1× ▲" is the last 15 minutes against the same 15 minutes on other days, and which way the price went. The
signal board's VOL square is the last bar's volume against normal for that bar, green when heavy volume pushed the
price up, red when it pushed it down, white when the volume was ordinary.

**Scan:** on a ticker's tab, SCAN EVERY EXPIRATION lists calls or puts across every expiration up to DAYS OUT
(7 to 90), within the tab's budget and above a MIN DELTA, with lottery tickets hidden unless you show them. Each row:
COST (one contract), DELTA, PER $1 (what one contract gains or loses on a $1 move), PER $100 (that for every $100
spent), DECAY / DAY (what it loses to time each day if nothing else changes) and SPREAD. Sort by BEST TRADE-OFF,
CHEAPEST, HIGHEST DELTA, MOST PER $100, LEAST DECAY or TIGHTEST SPREAD. BEST TRADE-OFF keeps only the contracts nothing
else beats on both price and delta (ties go to the one decaying slower). Tap a row to pick it. From Tastytrade the
first 10 expirations in range are quoted live; from CBOE, all of them, 15 minutes late.

**GO / HOLD / CUT:** set your rules once (target +$50 net, stop −$40, DAY TRADE sells by 15:45 or SWING holds overnight
until 2 days before expiry; fees per contract if your broker charges them). The contract list then gives every contract
a verdict and a chance of hitting your target before your exit, and the card on top names the best one with GO or WAIT
and the checks behind it. Once you've bought (I BOUGHT IT), the position shows one word: HOLD, TAKE PROFIT at your
target, CUT at your stop (or before earnings on a swing), or TIME'S UP. When you sell, type your fill and press RECORD
SALE to record it and close the position.

Why these rules, from recent research on retail option traders:
- Spreads on cheap short-dated options average about 12%, and costs, not bad direction calls, were most of what retail
  lost (Bryzgalova, Pavlova & Sikorskaya 2023; Beckmeyer, Branger & Gayda 2023). So profit is counted at the bid, after fees.
- Far out-of-the-money, near-expiry "lottery" options do worse than other options (Boyer & Vorkink 2014): never a GO.
- Buying before earnings and holding through them loses on average (de Silva, Smith & So 2023): a swing never holds
  through earnings unless you tick the box.
- Exits fixed in advance undo the habit of selling winners early and riding losers (Fischbacher, Hoffmann & Schudy 2017);
  stops work when not set too tight (Kaminski & Lo 2014). So the target and stop are set when you buy.
- Retail option losses persist and buying on attention hurts (Bauer, Cosemans & Eichholtz 2009; Barber et al. 2022): a
  15-minute cool-down after a CUT.

The chance figures assume a random walk at the option's own implied volatility, so they are a fair-odds yardstick,
not a prediction.

**Signals:** the SIGNALS tab is a board with one block per ticker (from your open tabs, and optionally the market monitor), one line per timeframe (1 min to week), and one square per indicator: VWAP (close above or below the 20-bar moving VWAP), EMA 9 (close above or below it), S-VWAP (intraday: close above or below the regular-session VWAP, which starts
again at each 09:30 open, full colour at its 1-standard-deviation band, marked ±1σ / ±2σ beyond the bands) and VOL.
Tab charts on intraday timeframes draw the session VWAP with its 1σ and 2σ bands (the S-VWAP toggle).
RVOL (intraday) is the time-of-day cumulative RVOL: the session's volume since 09:30 against the average of the previous
20 sessions' at the same bar; green at 1.5x and over (marked 2x from 2), red under 0.8x, white between. Its histogram
fills the lower pane of tab charts (the RVOL button), coloured like the script with lines at 0.8, 1, 1.5
and 2. 1-minute bars reach back 5 days, so there it averages the sessions it has.
The last column, STRUCTURE, is not a coloured square: it says where price is and what it just did there (below).
Green is bullish, red bearish, white neutral; the deeper the colour, the stronger the reading. Every time a square changes colour it goes into the alert log with that line's squares at that moment, pops up as a toast on whatever page is open, adds to the count on the tab, and can show a browser notification. Filter the log by ticker, line, indicator, colour (green, red, neutral) and period (last hour, today, 7 days); the filter is remembered, and the log keeps the last 1,000 changes. Checks run every 15 seconds while the page is open; changes that happened while it was closed are logged when you come back.

**Structure:** levels, zones and the value area are places, and what matters is how price behaves at them, so they
are words, not colours. The places, on each timeframe from candles already closed: support and resistance levels
touched 2 or more times, unbroken supply and demand zones (the "VWAP Supply & Demand Zones PRO" rules: a zone forms on
a close across VWAP with volume over 1.2x its 20-bar average and a body over half the 14-bar ATR; supply from the high
+ 0.5% down to VWAP, demand from VWAP down to the low - 0.5%; a close beyond breaks it), the value area high and low
of the last 100 candles' volume profile (FRVP, 30 rows, 70%), and intraday the opening range (09:30-10:00, only on
a day that has its 09:30 candle) and yesterday's high, low and close (regular session only: pre-market and after-hours
candles never make or test a session place). The behaviours: FAILED BREAK (closed beyond a place, then straight back), BROKE AND
HELD (two closes beyond), RETEST HELD (came back to a broken place and bounced off its new side), BOUNCED OFF /
REJECTED AT (wicked into it and closed away, on a candle at least half an ATR from high to low), BACK IN VALUE (re-entered the value area from outside), and GAP HELD /
GAP FILLED. ▲ means it points up, ▼ down; each carries its volume against the last 20 candles. Every place has an
id: a level that drifts as new touches are added stays the same level, and the same behaviour at the same place
repeats only after 6 candles. A pattern over several candles (failed break, break and hold, retest, back in value) is
judged against the place as it stood when the pattern started, not as it has moved since. The board's STRUCTURE
column, the tab's STRUCTURE card, the market monitor cards, the timelapse's STRUCTURE block, AFTER A CHANGE, the replay
and the alert log all show the same reading, and each new behaviour is logged and scored like a colour change. The old
S&D ZONE, BIAS and FRVP squares are gone, and TREND no longer counts the zone balance or the value area. `tests/structure.test.mjs` checks that a behaviour never uses a later candle.

**Timelapse:** SIGNALS → TIMELAPSE replays one ticker's board squares over time, a STRUCTURE block first (one lane per
timeframe, ▲/▼ marks at each behaviour, bigger on heavy volume) with a list of behaviours under it: everything from
5 minutes up, louder the longer the timeframe (30 minutes and up get a marker, daily and weekly in bold, and past 150
the longest timeframes are kept first), and each row says what backs it up ("with 15 MIN, 5 MIN": the same direction
on another timeframe at the same time). A 1-minute behaviour is listed only when a 5-minute to hourly behaviour
pointing the same way overlaps it in time, or it is one of 3 or more 1-minute behaviours in a row the same way, each
within 5 minutes; the others stay on the lane, faint, and the list says how many were left out). Behaviours on
different timeframes that point the same way at the same time are one LINKED entry, headed by the longest timeframe's
behaviour with the others indented under it (daily and weekly stay on their own rows). Hover a mark or a row and it
glows on the lanes and in the list together with everything linked to it, while the other marks dim.), then one block per
indicator (VWAP, S-VWAP, EMA 9, VOL) with its timeframes stacked inside it (1, 5, 15 and 30 minutes, hourly, daily, weekly), so one indicator's story on
every timeframe reads together. Each timeframe is a strip of colour runs: green, white or red as the board would have shown it when each bar
closed (rebuilt from the bars, so it doesn't matter whether the page was open), deeper for stronger. On the right, its
colour now and how long it has held; hover a stretch for when it started and ended. CHANGES lists every change, newest
first, with how long the colour before it lasted. Lengths are trading time. Set a PERIOD (TODAY, 2 DAYS, 5 DAYS,
1 MONTH, or your own FROM and TO dates) to link every timeframe to the same days on one shared axis, so a moment sits
at the same place in every block (days the market was closed drop out); STANDARD goes back to each timeframe's own
stretch. A timeframe whose bars don't reach back that far says so. $ PRICE (on/off) adds the price over each
timeframe on the same axis and, on every stretch of colour, how much the price moved while it lasted, in dollars and
percent: from the close where the indicator turned that colour to the close where it changed again, or to now. The
change log shows the move during the colour that ended, and each indicator's name its average move while green and
while red.

**The replay doesn't cheat, and it waits until a colour can be trusted.** `tests/replay.test.mjs` computes every square
at every candle twice, once from only the candles up to it (what the board could have shown live) and once from the
full history (what the replay shows), and fails on any difference; planting a one-candle peek into the future in the
volume profile or the zone breaks makes it fail. `node scripts/replay_check.mjs --warm` does the same on real candles
(no differences found on SPY, QQQ, NVDA, AAPL, TSLA, AMD, every timeframe) and also measures how much each colour
depends on where the history starts. The zones and their BIAS remember zones formed and broken long before, so the
timelapse only colours a square once it has enough candles behind it: 25 for VWAP, session VWAP and EMA 9, 100 for
FRVP, and for S&D ZONE and BIAS 800 on 1 minute, 400 on 5 minutes and daily, 100 on 15 minutes to hourly. RVOL waits
for 3 earlier sessions and VOL for 3 earlier days of the same time slot. Until then the strip is hatched, marked
"warming up", and the first colour after it doesn't count as a change. After the warm-up, a later starting point
changes under 1% of colours for every square except VOL and RVOL on intraday candles (up to 10% on 1 minute): Yahoo
keeps only 5 days of 1-minute and 10 of 5-minute candles, so they compare with fewer earlier days than the 20 they're
built for, and the hover text says how many. The live board's VOL and the timelapse's now use the same formula (the
median of the time slot on earlier days intraday, the average of the 20 bars before on daily and weekly).

**Replay.** With a PERIOD linked, the REPLAY panel at the top of the timelapse has a cursor: drag it, step it a
candle at a time, or press PLAY. A dashed line marks the moment on every strip. The panel's board shows every chosen
timeframe's squares as optlab showed them then, each as of its last closed candle (an hour still forming isn't used).
Its chart shows the finest timeframe's candles up to the cursor, with later ones faded. PAUSE AND GUESS hides
everything after the cursor (the strips, the colours now, the change logs, the stats) and asks for your call on the
next few candles (UP, FLAT within a quarter of an ATR, or DOWN, from the next open), then shows what happened and keeps
your tally. Blind guessing gets about 33%. The CONTEXT lane on the same axis marks the open and its first 30 minutes,
earnings reports (E, from Nasdaq's last four), opening gaps of 1% or more (▲ ▼), the economic releases you list under
ECONOMIC RELEASES YOU FOLLOW (one per line, "2026-12-10 08:30 CPI", New York time), and every signal SCORES saved for
the ticker (•, green long, red short; hover for its grade).

**After a change.** Below the strips, AFTER A CHANGE measures what the price did after each square turned green or
red, traded the way you could have traded it live: in at the next candle's open, long on green and short on red,
0.02% taken off for costs, out 3, 6 or 12 candles later (CANDLES). Each row reads like "5 MIN VWAP → GREEN: +0.08% vs
+0.03% normal · n=42", with the best and worst move along the way. Normal is the same trade from every candle in the
stretch, so a change only counts if it beats just being in the market then. A green edge marks a difference bigger than
chance (two standard errors), a red edge one that does worse. Each change is also graded the way SCORES grades a signal
(a 1 ATR target and stop, 20 candles; both in one candle counts as the stop), against every candle. Numbers from fewer
than 30 changes are grey. Changes during warm-up don't count. ALL MONITOR TICKERS pools every ticker in the monitor; n is
always shown. OVER picks every candle on hand or only the linked period.

With two or more timeframes chosen, each indicator gets an **ALIGNED** strip: green where every chosen timeframe is
green, red where every one is red, white otherwise, timed on the finest timeframe's candles (a coarser candle counts
once it has closed, never while it's forming). The ALL ALIGNED rows run the same test on the moments they all come into
line. CHANGE SPREADS TO says how often a change on the finest timeframe reaches each coarser one before the fine one
changes back, and the median time it takes. SAME COLOUR shows, for every pair of squares, how often they show the same
colour: VWAP, EMA 9 and S-VWAP agreeing 70–80% of the time means they're mostly one signal, not three.

**Candles are kept.** Every intraday candle optlab fetches (1, 5, 15 and 30 minutes, hourly) is saved in a SQLite
file, `candles.db`, next to the other stores, so history keeps growing past Yahoo's window (5 days of 1-minute
candles, 10 of 5-minute, a month of 15- and 30-minute). A candle seen again replaces the saved copy, so one saved
while it was still forming is corrected. The server refreshes the candles of every symbol looked at in the last 30
days every 4 hours, so there are no holes on days the page isn't open. The timelapse asks for the saved history (30
days of 1-minute candles, 90 of 5-minute, 6 months of 15-minute, a year of 30-minute, two of hourly); everything else
still uses Yahoo's window. `GET /api/candles` shows what's saved. Kept for 4 months (1-minute) to 5 years (hourly).

**1-minute bars** are a timeframe everywhere the others are (tab charts, the market monitor, the signal board, the
timelapse), covering the last 5 trading days.

**Market monitor:** on the OMNI-CONSOLE page (merged with the console's cards), cards for the symbols you watch whether or not you hold them (trend health from VWAP, session VWAP and EMA 9, volume, structure, nearest support and resistance). The page opens there. On every other page, a dock pinned to the bottom shows the same symbols; tap one to see how it relates to the open tab's ticker.

Your pick is remembered in the browser, and its live P&L refreshes every 15 seconds. Nothing places a trade.

## Run it

```bash
python -m venv .venv
.venv/bin/pip install -r requirements.txt
bash scripts/run.sh            # http://127.0.0.1:8600
```

Over Tailscale it's the same address as before, `https://<computer>.<tailnet>.ts.net/`, because it uses the same port (8600) as the old dashboard.

## OMNI-CONSOLE: every behaviour, every ticker, graded

The OMNI-CONSOLE tab watches every ticker in your tabs and on the market monitor (which sits on the same page), on 1 min, 5 min, 15 min, 30 min,
1 hour and daily candles at once, from the moment the page loads (whatever page you're on). Each structure behaviour is
graded by what it has actually been worth in the structure backtest:

- **PROVEN**: read WORKS on its timeframe (or all timeframes together). Today that's *back in value* (daily from
  below, hourly from above, and from below on every timeframe pooled) and *bounced off* on 1-minute candles.
- **LEANS**: at least +0.10 ATR the right way in both halves of the period, but not proven.
- **UNPROVEN**: no measurable edge so far; context, not a signal.
- **AGAINST**: price has tended to go the other way after it (5-minute *retest held* down). A warning.

**Impact** is the measured edge (ATRs over the next 6 candles of that timeframe) times today's ATR: a typical extra
move per share, not a promise. **READ** adds up each ticker's graded behaviours still in play: BACKED UP/DOWN when a
PROVEN one leads, LEANS when only LEANS ones do, MIXED when they disagree, UNPROVEN ONLY or QUIET.

**Cards:** the console and the market monitor are one list (watched symbols, positions, open tabs), one card per
ticker, strongest read first: price, trend, volume and structure from the monitor; the READ, the strongest behaviour
in play on each timeframe and the strongest graded one from the console; and under the support/resistance bar,
**room to run**: whether the expected move (the impact in dollars) fits before the next level that way ("RUNS INTO R"
when it doesn't). Room to run is a reality check, not part of the grade, and isn't backtested. A card glows NEW after a
pop-up until you point at it; clicking a card shows only that ticker in the feed. **TABLE** switches to one compact
row per ticker for long lists.

Pop-ups (a toast, an optional tone and system notification, a count on the tab) fire for new behaviours on a candle
that just closed: by default PROVEN and AGAINST only, which is a handful a day; **+ LEANS** or **EVERYTHING** for more.
1-minute behaviours count only when another timeframe backs them or they're the 3rd in a quick run.

Links to other timeframes are shown but don't raise the grade: counted fairly (only timeframes whose candle had
already closed when the alert fired), linked behaviours showed no extra edge. Counted with hindsight they looked
like +0.27 ATR, which was look-ahead. Refresh the grades after collecting more candles:

    node scripts/structure_backtest.mjs --tf 1m,5m,15m,30m,1h,1d --emit src/optlab/web/impact.js
    node scripts/structure_backtest.mjs --tf 1m,5m,15m,30m,1h --by linked     # linked vs solo, per behaviour

### On your phone, without your computer (GitHub Codespaces)

When the computer that runs optlab is off, run a copy on GitHub's machines instead:

1. On your phone, open the repository on github.com (in the browser, not the GitHub app), switch to the branch you
   use, then **Code → Codespaces → Create codespace on <branch>**.
2. Wait a couple of minutes while it sets up; optlab starts by itself (`scripts/codespace.sh`).
3. Open the **PORTS** tab and tap the address next to **optlab (8600)**, or go to
   `https://<codespace-name>-8600.app.github.dev`. The port is private: only your GitHub login opens it.

The copy has its own scores and calls (not your computer's), no option chains unless you add your Tastytrade
details as Codespaces secrets, and it stops after about 30 idle minutes (open it again from **Code → Codespaces**).
Personal GitHub accounts get a monthly allowance of free Codespaces hours; stop or delete it when you're done.

## Live option quotes from Tastytrade

CBOE's free delayed feed now turns optlab's requests away, so option chains need a Tastytrade account (free API access
for account holders, real-time quotes). Tastytrade's API sends quotes to **funded** accounts only: an account with no
money in it logs in and lists the chain, then gets HTTP 403 on the prices. optlab only asks for read access: it can't
place, change or cancel an order.

1. On [my.tastytrade.com](https://my.tastytrade.com): **Manage → My Profile → API → OAuth Applications**, create an
   application with the **read** scope only. Copy its **client secret**.
2. Next to the application, **Manage → Create Grant**. Copy the **refresh token** it shows.
3. On the computer that runs optlab, save both in a file only you can read:

   ```bash
   mkdir -p ~/.config/optlab
   printf '{"client_secret": "%s", "refresh_token": "%s"}\n' 'PASTE-SECRET' 'PASTE-TOKEN' > ~/.config/optlab/tastytrade.json
   chmod 600 ~/.config/optlab/tastytrade.json
   ```

   (Or set `TASTYTRADE_CLIENT_SECRET` and `TASTYTRADE_REFRESH_TOKEN` in optlab's environment instead.)
4. Check it: `PYTHONPATH=src .venv/bin/python -m optlab.tasty SPY` should print SPY's price and a quoted call.
5. Restart optlab (`bash scripts/run.sh`, or the autoupdate service restarts it). The header then says
   **OPTIONS LIVE (TASTYTRADE)**.

The secret and token stay on the server: the page never sees them. Quotes are fetched for the strikes near the price
on the expiration you're looking at, every 15 seconds. Tastytrade's quotes carry no implied volatility, delta or open
interest, so optlab works out IV and delta from each contract's mid price; open interest isn't shown. Without the file,
optlab falls back to CBOE.

## Trading through Alpaca (you approve every order)

The **TRADER** sends orders to Alpaca, **only when you press PLACE**. Nothing trades on its own. It's an overlay on
every tab: collapsed, a bar at the bottom with your open positions and their P&L (click a position to open a sell
ticket); click **$ TRADER** to open the full ticket. With **FOLLOW** on it picks up the ticker you're looking at: the tab
you open or switch to, a ticker you type in, the timelapse's ticker, a monitor card you click. It never replaces a
ticket you're in the middle of (a preview waiting, typing in it, prices you typed): it shows **SWITCH TO** that ticker instead.

1. Create **paper** keys on Alpaca's paper account (the key ID starts with PK) and type them into
   `~/.config/optlab/alpaca.json` yourself: `{"key_id": "PK...", "secret_key": "...", "paper": true}`, then `chmod 600` it.
   Check them with `PYTHONPATH=src .venv/bin/python -m optlab.alpaca`. optlab refuses to trade with live keys in that file.
2. In the trader, switch **TRADING ON** and set your limits: dollars per trade, orders a day, daily loss stop.
3. Fill the ticket yourself, or let optlab fill it: **TICKET** on a PROVEN or AGAINST behaviour in the feed (buy shares,
   stop and target one expected move away; a down signal sells what you hold, never shorts), **SEND TO TICKET** on a
   ticker tab's contract (buy to open at the ask), or **SELL TICKET** on a position.
   For an option, pick OPTION and type the ticker (SPY): choose the expiration, CALL or PUT, and the strike from the list
   (bid / ask and delta beside each); the contract code fills in for you. Option prices come from Tastytrade.
   **ASSIST** fills the rest as soon as you type a symbol: the limit from the live price (an option's BID, MID or ASK),
   the quantity that fits in SPEND $ (your per-trade limit by default), and for stock buys a stop and target from the daily
   ATR (TIGHT, NORMAL or WIDE, aiming at twice the risk; OFF for none). Type in a field and it's yours: assist stops filling
   it, and the size, stop and target follow a limit you type.
4. **PREVIEW** runs every check on the server. **PLACE** sends exactly that previewed order, once (a preview lasts 2 minutes).

The rules, all enforced on the server (`src/optlab/broker.py`): limit orders only, good for the day; stocks buy (optionally
with a stop and target) or sell what you hold; options buy to open or sell to close, never sold to open; the cost within
your per-trade limit and buying power; no more than your orders a day; nothing new once the day's loss reaches the stop;
a stock's limit within 5% of its price. **KILL SWITCH** cancels every open order and refuses new ones until RESUME.
Every placed, refused, failed or cancelled order goes to the journal (`~/.local/share/optlab/trades.jsonl`).

**Live trading** is off and can't be switched on from the page. It needs live keys in a separate file,
`~/.config/optlab/alpaca-live.json` (`"paper": false`), and `"live": true` typed by hand into
`~/.local/share/optlab/trading.json`. The panel then reads LIVE: REAL MONEY and asks again before each order.
The signals' edge was measured on stock moves, not after option costs: paper-trade first and compare the journal with the backtest.

## Is the data real?

- **Source and age on everything:** next to the price, "YAHOO · 3s" (and "LAST TRADE 16:00 ET" once the last trade is
  old, after the close or in a halt); on the chart, "YAHOO · 15 MIN CANDLES · 40s OLD". It turns amber when a little
  old and red when stale.
- **Stale data is loud:** a red ⚠ STALE DATA bar across the top (it stays in view as you scroll) says which source
  isn't answering, for how long and why, and how old the price and candles on screen are. It clears itself when the
  source is back. When optlab's own server stops answering, it says that everything on screen is frozen.
- **Health check:** click the LIVE badge for every data source (Yahoo prices, Yahoo candles, CBOE or Tastytrade
  options, Nasdaq earnings): up or down, when it last answered, and its last error. The same is at `/api/health`.
- **One server fetches for every tab:** each source is asked at most once per refresh however many tabs are open.
  When a source fails, the last good copy is served (marked stale) and the source is left alone for 30 seconds,
  instead of being asked again by every request. A dropped connection or timeout counts as a failure like any other
  (it used to make the server answer "Something went wrong"), and when Yahoo's batch price request fails, at most 3
  tickers are retried one by one per request (it used to retry every ticker, every 3 seconds).

## Keeping score

SIGNALS → SCORES grades every signal optlab makes, so you can see which ones are worth anything.

- **Saved as it happens:** each square that turns green or red on the board, and each level event (test, break,
  bounce, failed break), is saved on the server with the price, the ATR of its timeframe and what the market looked
  like (the line's other squares, the day's change, relative volume, the level read). The server accepts a signal only
  within a few minutes of when it happened, so nothing can be added afterwards. Changes found when you come back to
  the page aren't saved, since their price at the time isn't known. Signals are made in the page, so only signals
  from while optlab is open in a browser are saved.
- **Graded the same way every time:** the target is 1 ATR in the signal's direction and the stop is 1 ATR against
  it. The server checks which one price reached first on finer candles over the next 20 of the signal's candles. A
  candle that reaches both counts as the stop. It does this every 5 minutes, using the candles it already keeps for
  the charts.
- **The baseline:** one row per signal and timeframe. It shows WIN % (targets out of targets and stops, with its 95%
  margin) against RANDOM: for every signal the server also grades 10 entries at random moments on the same ticker and
  candles, in a random direction, by the same rule (they win a little under 50%, since a candle reaching both is a
  stop), the average result in R, and how far price went for and against. UP FIRST is how
  often price went up first at those same moments, so a signal that only won because the market rose is easy to spot.
  Under 30 graded signals a row says "too few to tell".
- Kept in `~/.local/share/optlab/scores.json` (the newest 5000).

## Pickier signals

Every level card, under each ticker on the board and on the ticker's tab, ends with the setup: either
**GOOD SETUP** or **NO GOOD SETUP RIGHT NOW** with the reason. Doing nothing is a feature.

- **The market's mood first:** MARKET TRENDING UP / TRENDING DOWN / CHOPPY / MIXED, from how straight SPY moved over
  its last session of 30-minute candles (efficiency: under 0.15 choppy, 0.35 and over trending). **PANICKY** when VIX
  is 30 or more, VIX is up 15% or more today, or SPY is down 2.5% or more. The ticker's own timeframe is read the
  same way. Earnings before the setup could play out (a few hours on 5-minute levels, about 3 days on hourly,
  20 sessions on daily) count against it.
- **Setups:** BOUNCE OFF SUPPORT and FAILED BREAK UP (levels holding), BREAKOUT and BREAKDOWN (levels breaking). A
  test still in progress leans the way its odds lean, or makes no call.
- **For and against:** the 30m–1h trend, the 1–15 minute push, the market's mood (choppy favours levels holding and
  argues against breaks; a trend favours setups that go with it), the ticker's own mood, volume behind a break, room to
  the next level before a 1 ATR target, and earnings.
- **States:** DEVELOPING (a test in progress, or a break not yet closed beyond the level on a candle of the levels'
  timeframe), CONFIRMED, INVALIDATED (went 1 ATR against itself, or price went back through the level; shown for 15
  minutes), STALE (stale data, price already ran 1 ATR from the level so it's late to chase, or it has been around
  longer than 20 candles of its timeframe).
- **Good setup:** confirmed, not in a panicky market or before earnings, and at least two more reasons for it than
  against. GOOD SETUPS NOW above the board lists them, or says there are none.
- **Alerts:** ALERTS: GOOD SETUPS ONLY (on by default) shows toasts, notifications and the count on the tab only for
  good setups. Turn it off for every change. The log keeps everything either way.
- **Graded separately:** good setups go to SIGNALS → SCORES on rows of their own (GOOD · BREAKOUT and so on), beside
  every level signal of the same kind. These rules are a starting point, not proven. If the GOOD rows don't beat the
  plain ones after a few weeks, being picky this way isn't helping.

## New setups, tested before they're kept

Step 4 of the plan: a setup stays only if it beats random entries. Two backtests grade setups the same way the
scorecard does (needs optlab running, for `/api/bars`):

```bash
node scripts/setup_backtest.mjs --tf 1h          # WITH THE TREND: the trend vote turning to agree with the daily trend
node scripts/level_setup_backtest.mjs --tf 1h    # the level setups and the GOOD SETUP rule
```

First results (12 tickers, December 2026):

- **WITH THE TREND: dropped.** The hourly trend vote turning to agree with the daily trend (close above its 50-day
  average and above 20 sessions ago) didn't beat random entries on 15m, 30m, 1h or daily candles. Trading in the
  daily trend's direction at any time did worse than random on hourly candles over 6 months (−4.0 ±1.5 points).
- **Level events as such: no edge** on any timeframe (within a point of random). Short setups won and long ones
  lost, and SPY fell over the period, so the level setups are compared with random entries in the same direction.
- **GOOD SETUP** (Step 3's rules) against same-direction random entries: 1h levels **+8.8 ±7.8** points of win rate,
  30m +5.0 ±7.2, 5m +2.5 ±4.5, 15m −2.6 ±5.8, daily −7.3 ±10.8. Only the 1h result is clear, and one clear result
  in five can be luck. (Re-run after TREND dropped the value-area and zone votes; on the same candles the old 5-vote
  TREND gave 1h +8.1, 30m +4.7, 5m +1.7, 15m −1.2, daily −5.6, all within each other's margins.) The windows are short (a month or less of fine candles) and have no VIX, volume or earnings
  history. Each good setup's card says what the backtest found on its timeframe. The live scores decide.

### Which structure behaviours work

```bash
node scripts/structure_backtest.mjs                      # 20 tickers, 5m 15m 1h 1d; --by place or --by vol to split rows
```

It runs the same `structure.js` the browser runs (a test keeps it free of anything browser-only) on every candle,
and measures each behaviour by its **edge**: the move after it, in ATRs, in the direction it points, minus what going
that way on the same ticker over the same days was worth anyway (so a rising market doesn't make every ▲ look good).
The baseline leaves out candles whose forward window overlaps the pattern's lead-up or the behaviour's own outcome:
without that, the breakout that makes a BROKE AND HELD leaked into its baseline and made it look like it reversed.
The same behaviour within a candle on correlated tickers (returns correlating 0.5 or more) counts as one try, and the
95% ranges count same-day tries (same-week on daily) together. Each row reads WORKS or BACKWARDS only if its range at
6 candles clears zero and both halves of the period agree; NOTHING if the range sits within ±0.15 ATR (too small to
pay an option's spread). A PLACEBO row of random candles in random directions is the check on the method: over 8
random seeds (40 rows) it never read WORKS or BACKWARDS.

First results (December 2026; 5m covers 3 weeks, 15m a month, 1h 6 months, daily 4½ years):

- **BACK IN VALUE is the only behaviour with an edge.** From below: +0.23 ±0.23 ATR after 6 candles, +0.91 after 24
  (daily +0.49 ±0.35). From above: +0.20 ±0.22 after 6, +0.67 after 24 (hourly +0.54 ±0.39), both halves agreeing.
  The edge grows with time: it's a move back across the value area, not a quick pop.
- **GAP UP HELD** looks good (+0.46 ±0.44) but on 33 tries from a few weeks of intraday candles: a lead, not a result.
- **BROKE AND HELD, FAILED BREAK, BOUNCED OFF / REJECTED AT and RETEST HELD: no edge found.** Thousands of tries
  each, every average within ±0.15 ATR of zero; BROKE ABOVE, HELD is measured tightly enough to call it nothing.
  REJECTED AT and RETEST HELD (down) lean slightly the wrong way on every timeframe, not enough to be sure.
- Intraday rows are thin until the candle store has more history; run it again in a few weeks.

## Are options cheap or expensive?

Each ticker's tab has an OPTIONS PRICING card. It never says which way the stock goes, only whether buying options
is a good way to make the trade.

- **IV against how much the stock moves:** the options' implied volatility (CBOE's 30-day IV, or the at-the-money
  IV of the expiration nearest 30 days on Tastytrade) against the stock's realised volatility over the last 20
  sessions. CHEAP under 1.0×, PRICEY over 1.4×, else NORMAL. The card shows the same thing in dollars: what an
  at-the-money straddle costs for the next 5 sessions (about 0.8 × price × IV × √(5/252)) against what the stock
  moves at its recent pace. Research basis: implied volatility has on average been above the volatility that followed
  (Carr & Wu, 2009), and stock options with IV far above recent realised volatility have done worse afterwards
  (Goyal & Saretto, 2009).
- **The earnings move:** with a report within two weeks, the at-the-money straddle of the first expiration after it,
  as a % of the price, against the stock's reaction to its last 4 reports (dates from Nasdaq; the bigger of the
  report day's and the next day's move, since past reports don't say before the open or after the close). PRICED
  RICH at 1.25× the past average or more, PRICED CHEAP at 0.8× or less.
- **Graded on SIGNALS → SCORES:** IV readings are saved once a session per open ticker (after 09:45) and graded 5
  sessions later. Earnings readings are updated until the report starts, then graded on the reaction. Both ask
  whether the stock moved more than the options priced, and each group is compared with all readings together.
  Readings with earnings inside the 5 sessions are kept apart. The cut-offs are a first guess; the grades will say
  whether they sort cheap from pricey. Kept in `~/.local/share/optlab/edges.json`.

## Live and delayed

Stock prices are live everywhere: tab headers, the market monitor, the dock, the signal board and the trend on every
timeframe, refreshed every 3 seconds in one batch request. Option quotes come from CBOE 15 minutes late. A position's
WORTH NOW and LIVE P&L are therefore a live estimate: the delayed option price moved by what the stock's move since
then is worth at that option's own implied volatility. The delayed quote is shown underneath. The estimate is off
mainly when volatility itself jumps (news, a sudden spike) inside those 15 minutes.

## Staying up to date

While the page is open, prices, P&L, charts and the market monitor refresh every 15 seconds, and straight away when you
come back to the page. The header shows when the last refresh happened; it turns amber if updates stop arriving.

To have new versions install themselves, run this once on the computer that runs optlab:

```bash
bash scripts/install_autoupdate.sh          # checks every 5 minutes; --off to stop
journalctl --user -u optlab-update          # what it did
```

It pulls new commits for the branch you're on, restarts the app when its server code changed, and open pages reload
themselves within a minute, keeping your tabs and settings. It only fast-forwards: if you've edited files that came
from GitHub, or made your own commits, it leaves everything alone and says so in that log. To update once by hand,
run `bash scripts/autoupdate.sh`.

## How the simulation works

- **Option value:** Black-Scholes, with the contract's implied volatility solved from its market price, so it starts exactly at the market.
- **Scenarios:** each is a scripted price story (reach resistance, break it, follow through) plus random noise sized from the stock's own 20-day volatility.
- **Volume** sets how far a move goes, not which way: moves scale with the square root of relative volume, and a surge fades by half every 2 days.
- **Volatility** rises 3% for each 1% the price falls, eases 1.5% for each 1% it rises, and gets a small lift from a volume surge.
- **Resistance and support** come from swing highs and lows over the RANGE you pick: swing points within half a day's average range of each other are one level, and each is a touch. The nearest above and below drive the scenarios; tap another level, or type your own.

A simulation shows what follows from these assumptions. It is not a forecast.

## Tests

```bash
.venv/bin/python -m pytest tests     # data and server
node --test tests/*.mjs              # the simulation and indicator maths
```
