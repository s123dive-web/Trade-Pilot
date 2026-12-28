# Decisions

Newest questions first come from the owner; the rest are choices made while building. Change one by editing it here and in the code named beside it.

## Settled with the owner (26 Dec 2026)
| # | Question | Answer |
|---|---|---|
| D1 | G7 needs a quantity, but Risk Check runs before the Sizer | Risk Check calls the same sizing function to preview the quantity. Agent order and gate order stay as written. If the size is 0, G7 is marked "not checked" and the Sizer skips the trade with "size below one lot". |
| D2 | Price of the 15:10 exit in REPLAY | Open of the 15:00 candle, the last price known for certain before 15:10. High and low of that candle are ignored. |
| D3 | `sample-data/answer_key.json` was not supplied at first | The owner supplied it during P7. All 5 sizing cases, the cost case and the 3 signals match without any change to `core/`. REPLAY now uses its fixture rates, so REPLAY charges are higher than in the P2 to P6 screenshots. The key gives one flat brokerage, so it is used for stocks and options alike. |
| D4 | Run mode is GATED in the spec | The owner asked for P0 to P5 in one go, then P6, then P7. P7 is the last phase of version 1. |

## Choices made while building (owner can overrule)
| # | Gap in the spec | Choice | Where |
|---|---|---|---|
| D5 | The SL (stop-loss limit) order needs a limit price; the spec gives only the trigger | Limit sits beyond the trigger by 5% for options, 0.5% for stocks. Too tight and a fast move skips the stop; too wide and the fill can be worse. Confirmed by the owner. | `config/strategy.json` |
| D6 | A stop-loss that triggers but does not fill | After 30 seconds the app cancels it, confirms, then exits with a LIMIT order at the current price. That order is replaced every 30 seconds until flat, sooner if the price leaves it behind (D45). | `engine/executor.ts` |
| D7 | Order type for target, opposite-signal and daily-loss exits | LIMIT, priced like an entry (0.1% through the best price). O6 allows MARKET only for the kill switch and 15:10. | `engine/executor.ts` |
| D8 | O6: crossing 100 order requests a day trips the kill switch, but the kill switch must still exit | Cancels, stop-losses and exits are always allowed. Only new entries are refused past the cap. | `engine/order-guard.ts` |
| D9 | "At most 1 order request per second" | The app waits its turn, so it never crosses the limit by itself. A request that would still cross it trips the kill switch. The second is measured on a clock that never goes back (D51). | `engine/order-guard.ts` |
| D10 | Capital used for sizing and loss limits | The `capital` setting, not the running balance. | `engine/engine.ts` |
| D11 | Which settings REPLAY uses | Always the shipped `config/strategy.json`, so the sample days always give the same result. | `server/runtime.ts` |
| D12 | REPLAY price gaps | If a candle opens beyond the stop, the fill is the open, not the stop price. | `brokers/replay.ts` |
| D13 | Time of a stop or target hit inside a REPLAY candle | Unknown, so it is stamped at the end of the candle. That makes the 30-minute cooldown stricter, not looser. | `engine/replay-driver.ts` |
| D14 | Where PAPER gets its 15-minute candles | From Kite's historical API, not rebuilt from ticks. The first read is 35 seconds after the candle closes, and a signal needs two reads in a row, 5 seconds apart, that say the same. After 90 seconds there is no signal from that candle. Missed ticks can then never bend an indicator. A candle that is missing or late blocks signals on that instrument, with the reason shown. Zerodha staff say on the Kite forum that this data can arrive late and do not recommend it for live strategies, and a user there saw candles change 30 seconds after the close. If Kite changes a candle after the app used it, the activity feed says so. **How often that happens is NOT VERIFIED.** | `server/price-feed.ts` |
| D15 | Rounding of charges | STT to the rupee, everything else summed exactly and rounded once to the paisa. | `core/costs.ts` |
| D16 | G9 freshness | Measured from when this server received the tick. | `core/gates.ts` |
| D17 | Kill switch button | Turning it on takes one tap. Turning it off asks for confirmation. | `web/src` |
| D18 | AI model ID | No default in the code. The Settings screen lists the models the owner's key can use, read live from the API. AI stays off until one is picked. | `ai/explainer.ts` |
| D19 | AI output | Dropped in favour of the plain-code reason if it has a number that is not in the journal row, is too long, or hints at future profit. | `ai/explainer.ts` |
| D20 | Zerodha's redirect after login does not carry a SameSite=Strict cookie | The redirect lands on a public page that holds no data. That page then sends the `request_token` to the API from our own origin, where the cookie applies. A one-time `state` value (Kite's `redirect_params`) ties the redirect to a login the owner started. | `server/app.ts` |
| D21 | Official `kiteconnect` client or our own | A small client of our own. Reading is in `api.ts`. The order side is alone in `orders.ts`, which only `server/live.ts` may import, so PAPER cannot reach it. A test checks this. | `brokers/kite/` |
| D22 | Product type for options orders | MIS, the same as stocks, so nothing can be carried overnight by mistake. | `engine/executor.ts` |
| D23 | L5: how the server learns its outbound IP | It asks `https://checkip.amazonaws.com`, which answers with the caller's address and nothing else. No key or account detail is sent. It runs only when the owner presses the button. L5 needs a press each day. | `server/runtime.ts` |
| D24 | Leaving PAPER, or logging out of Zerodha, with a PAPER trade open | Refused, because the trade needs live prices to close. The kill switch closes it first. | `server/runtime.ts` |
| D25 | A gap in the candles | A missing candle today stops that instrument until the data is whole again. A gap on an earlier day cuts the warm-up there, so no indicator runs across a hole. | `server/price-feed.ts` |
| D26 | The app or the login starts after a candle has closed | That candle never raises a signal. The first one that counts is the next to close. | `server/price-feed.ts` |
| D27 | What the AI may see | Instrument, signal, indicators, the failed check, prices, charges and results of a trade. Never quantity, balance, capital, name, user ID or tokens. | `ai/explainer.ts` |
| D28 | What counts towards the 60 calls | Every call, also a failed one, per IST day, in all modes together. Counted before the call is made. The library's own retries are off. Loading the list of models is not counted: it writes no text. | `ai/explainer.ts` |
| D29 | Daily summary | Written in plain code at 15:30 (PAPER and LIVE) or at the end of the play (REPLAY), shown on the Journal screen. AI adds its own text above it and never replaces it. | `server/runtime.ts` |
| D30 | L4: what is a PAPER "session", and how the app knows you saw the results | A day with at least one closed trade. "Seen" is recorded when the PAPER figures are on screen, and counts only once there are 10 days and 30 trades. | `core/live-gate.ts`, `server/runtime.ts` |
| D31 | A gate item stops being true while a LIVE trade is open | New trades stop at once. Orders that only close what the app opened still go out, because a failed check must never trap an open position. | `server/live.ts` |
| D32 | Leaving LIVE | Refused while a LIVE trade is open. Leaving uses the phrase up. A restart on the same day stays in LIVE. After 06:00 the app is in PAPER, and a LIVE trade still open keeps being managed after the next login. | `server/runtime.ts` |
| D33 | O5: the order book and the positions list can be a moment apart | Any difference blocks new trades at once. The red banner and the journal row come after 3 checks in a row, about 3 seconds. It clears by itself when both agree. No successful check for 3 minutes also blocks new trades. | `engine/engine.ts` |
| D34 | Orders you place by hand in the same Zerodha account | Intraday (MIS) ones count as a mismatch, so new trades stop until they are gone. The app never cancels or closes them, not even with the kill switch. Other products, such as delivery, are ignored. Confirmed by the owner. | `engine/engine.ts` |
| D35 | You, or Zerodha, close a LIVE trade outside the app | If a finished order explains the missing quantity exactly, it becomes part of the trade with its real price, and the stop-loss order shrinks or is cancelled. Otherwise it stays a mismatch. | `engine/engine.ts` |
| D36 | A LIVE trade from an earlier day that Zerodha no longer holds | Marked "unresolved" and left out of the results, because its exit price is not known here. The journal says to look it up in Kite. | `engine/engine.ts` |
| D37 | How much an exit may sell | Never more than the broker says is held, so an exit cannot open a new position. | `engine/executor.ts` |
| D38 | What a postback or a WebSocket order update may do | Only make the app read the order book again. Its contents are never used, even with a valid checksum. The address `/kite/postback` is open to the internet, and the checksum is its only key. | `server/postback.ts` |
| D39 | A Kite answer with status 5xx, 408 or none at all | Treated as "nobody knows": the order is looked up by its tag. A clear 4xx means it was not placed. | `brokers/kite/orders.ts` |
| D40 | A refusal that is only about the moment: 429, or the login has just ended | It says nothing about the order itself. A stop-loss order is tried again after 1 second, a standing stop-loss order is kept, and neither counts towards the two refusals that trip the kill switch. An entry is never tried again. The 100 requests a day still apply. | `engine/executor.ts` |
| D41 | A stop-loss request that got no answer and is not in the order book | The app looks for it for 10 seconds before it sends a new one, because two stop-loss orders could open a new position. **For those 10 seconds the trade has no stop-loss order.** | `engine/executor.ts` |
| D42 | Server setup | systemd and Caddy on Ubuntu, IPv4 only, data in `/var/lib/tradepilot`, code owned by root. | `docs/DEPLOYMENT.md`, `deploy/` |
| D43 | `config/charges.json` and `config/holidays.json` | Filled in at the owner's request on 26 Dec 2026 from zerodha.com/charges, NSE circulars CMTR/78111 and FAOP/78112, and BSE notice 20261222-8. The three holiday lists agree. Left out: the NSE investor protection fee, ₹0.01 a crore, which is far below a paisa per trade. 28 to 31 Dec 2026 were added on 28 Dec 2026 at the owner's request: NSE circulars CMTR/71775 and FAOP/71777 and the BSE 2026 holiday page list no holiday on them. Days before 28 Dec 2026 stay unknown. Tests use empty copies in `tests/fixtures/empty/`. | `config/` |
| D44 | An exit is due, but the last price is older than the G9 limit | The stop-loss order stays until a fresh price arrives. Before, it was cancelled for a LIMIT exit at an old price, which could leave the trade with neither. Exits at market (kill switch, 15:10, day loss) do not wait. | `engine/executor.ts` |
| D45 | An exit LIMIT order that the best price has moved past | Replaced after 5 seconds instead of 30, because the stop-loss is already cancelled by then. A price that keeps running can use up the 100 requests a day; that trips the kill switch, which exits at market. | `engine/executor.ts` |
| D46 | A stop-loss or target that rounds to zero or to the entry price | No trade, with the reason. Settings accept at most 90% for a stop-loss and for a stock target. | `core/sizing.ts`, `server/settings.ts` |
| D47 | Which strike for an index | Needs a fresh index price, checked like G9. An old one could pick the wrong strike. | `engine/engine.ts` |
| D48 | A fault in one trade | It is logged, and the other trades and the later timer steps still run. Before, one fault could stop the kill switch or 15:10 from closing the rest. | `engine/engine.ts` |
| D49 | Prices that never started, and a LIVE comparison with Zerodha that is overdue | Each is a banner on every screen. | `server/runtime.ts` |
| D50 | Screens | Today starts with what is happening now and the next step. "Watching" says which rule is not met. It shows the rules and is not a forecast. Every watched index has its own chart (owner, 28 Dec 2026). A trade's chart comes first and is larger. Watched stocks share one chart with a picker, because up to 20 charts would make a long page. Activity gets one line after each 15-minute check, naming what had no signal. Activity and Watching keep a fixed height and scroll inside their own boxes. Connect leads from login to starting PAPER. Settings accept `2,00,000`, and text that is not a number is refused instead of emptying the field. A saved setting can be undone. Two columns from 700 px, screens at the left edge from 1024 px. | `web/src/` |
| D51 | This computer's clock | Compared with the time in every answer from Kite. More than 5 seconds apart: no signal is taken, and a banner says what to do. If Kite's answers carry no time, nothing is checked, and only the 35 seconds of D14 protect against a fast clock. **Whether Kite sends it is NOT VERIFIED.** | `brokers/kite/http.ts`, `server/price-feed.ts` |
| D52 | The first message about a new option can come without bid and ask | The app waits up to 5 seconds for one that has both. After that G6 skips the trade as before. | `server/price-feed.ts` |
| D53 | AI text about winning and losing | Dropped when it does not fit the real result: a loss called a profit, or the reverse, or a result without its sign. The plain reason is then shown. | `ai/explainer.ts` |
| D54 | What is kept for judging PAPER afterwards (owner, 28 Dec 2026) | Three records, written in PAPER and LIVE and never in REPLAY. The 15-minute candles each signal was worked out from, the first version only. The result of every open trade once a minute, as if closed at the last price, with the age of that price. Every pause of more than a minute inside market hours, when the computer slept or the app was not running, also as a line in Activity. Trading code never reads them, and a record that cannot be saved is logged once and stops nothing. On 28 Dec 2026 the laptop slept from 11:36 to 13:08 and two PAPER trades closed late, below their stops. | `server/records.ts`, `server/db.ts` |

## Versions and docs read (U7), 26 Dec 2026
| Library | Version | Read |
|---|---|---|
| Node.js | 26 LTS (tested on 26.15.1; 24.12 or later also has what we use) | nodejs/node v26.x docs: `sqlite`, `typescript` |
| TypeScript | 6.0.3 | 7.x is out, but typescript-eslint 8.77 supports only versions below 6.1 |
| Fastify, and its cookie, static, websocket and rate-limit plugins | 5.12.10; 11.1.6, 11.0.0, 11.3.8, 11.3.1 | plugin READMEs, hook order for WebSocket auth |
| ws | 8.23.4 | README |
| React, Vite | 19.3.1, 8.4.6 | installed types |
| lightweight-charts | 5.4.0 | v5 guide: `addSeries`, `createPriceLine`, `createSeriesMarkers`, time zone notes |
| Vitest, Playwright | 5.1.2, 1.63.0 | Playwright is pinned to the browser build in the test container |
| @anthropic-ai/sdk | 1.25.0 | TypeScript README, error classes |
| Caddy | 2.11.9 | caddyserver.com docs: automatic HTTPS, `reverse_proxy`, `request_body`, install on Ubuntu |
| Kite Connect v3 | docs as of today, read through Context7 because kite.trade is blocked from the build container | login flow, `redirect_params`, instruments CSV, historical candles, WebSocket modes and byte layout, error codes, rate limits. Byte layout also checked against `zerodha/kiteconnectjs` `lib/ticker.ts`. For P6: placing, changing and cancelling orders, order statuses, positions, margins, postbacks and order limits |

`node:sqlite` is marked "release candidate" in the Node 26 docs, not yet stable. It was chosen because it needs no native build. All use of it is in `server/db.ts`.

Historical candles: the docs give 3 requests a second. All other read endpoints used here: 10 a second.
