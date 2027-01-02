# Owner checklist

Things only you can do. Nothing here has been tried on a real Zerodha account.

## Before PAPER
1. [ ] Create a Kite Connect app at developers.kite.trade. Check the current price there. Live prices and historical candles need the paid data plan.
2. [ ] Rent a small server and set it up with `docs/DEPLOYMENT.md`. A static IP is needed only for LIVE.
3. [ ] In the Kite app settings, set the redirect URL to `https://YOUR-ADDRESS/kite/callback`.
4. [ ] On the server: copy `.env.example` to `.env`, run `npm run hash-password` and `npm run make-keys`, and fill in the values. Never commit `.env`.
5. [ ] Compare `config/charges.json` with zerodha.com/charges. It was last compared with that page on 2 Jan 2027 (D120).
6. [ ] Compare `config/holidays.json` with the NSE and BSE lists. It covers 28 Dec 2026 to 31 Dec 2027 (D43). The exchanges sometimes add a holiday during the year: check their circulars each month, add it and restart. Fill in 2028 in December 2027. Do the same with the largest order sizes in `config/order-limits.json` (D99).
7. [ ] In Settings, add your stocks and choose the indices to watch.
8. [ ] Restart the server after changing any file in `config/` or `.env`.

## First PAPER day (manual, on your real Zerodha account)
The build was tested only against a mock Kite server written from the docs. Tick each item on a trading day and write down anything that differs.

1. [ ] Before 09:15, open Connect. "Charges file" and "Holidays file" both say "ready".
2. [ ] In Settings, switch the mode to PAPER. The badge says PAPER and "Paper results, not real".
3. [ ] Press "Log in to Zerodha". You land on Zerodha's own page (`kite.zerodha.com`). Check the address before you type anything.
4. [ ] After login you come back to Connect. It shows the last 2 characters of your user ID and an end time of 06:00 tomorrow. The address bar no longer holds a `request_token`.
5. [ ] Live prices say "Connected" and the number of instruments matches your watchlist.
6. [ ] Today shows a line in the feed for every 15-minute candle problem. After 09:30:05 the chart has a first candle. Compare two candles with the Kite chart: open, high, low, close.
7. [ ] If the feed says "candle did not arrive in time", Kite publishes later than D14 assumes. The same goes for "was not certain in time" and "changed the ... candle after the app had used it". Note how often it happens. Do not work around it.
8. [ ] For an index trade, compare the contract with Kite: expiry not today, strike nearest to the index, quantity a multiple of the lot size.
9. [ ] For a closed trade, compare the charges with Zerodha's brokerage calculator for the same prices and quantity.
10. [ ] Press the kill switch with a PAPER trade open. The trade closes and new ones are blocked. Turn it off again.
11. [ ] At 15:10 nothing is open. In the Kite app, your order book has **no** order from TradePilot.
12. [ ] After 06:00 the next day, Connect asks for a new login.
13. [ ] On Connect, press "Check the server address". It matches the static IP of your server (needed only for LIVE).
14. [ ] When a stock trade opens, Activity shows "Circuit limits today" for it. Compare both with the Kite app (G11). If a stock without a fixed limit is skipped at G11 every time, write that down.

## AI explainer (optional)
Tested only with a stand-in for the AI, never with a real key.

1. [ ] Put your own key in `.env` as `ANTHROPIC_API_KEY` and restart. Your AI provider charges for each call; check its current prices.
2. [ ] In Settings, open "AI explainer", pick a model, tick "Use AI for explanations" and save.
3. [ ] Play REPLAY once. Rows on the Journal screen say "AI-written" with the plain reason under them.

## Alerts on your phone (optional)
Tested only with a stand-in for Telegram, never with a real bot.

1. [ ] In Telegram, open BotFather, send `/newbot` and follow its questions. It gives you a token. Show it to nobody.
2. [ ] Put the token in `.env` as `TELEGRAM_BOT_TOKEN`.
3. [ ] Open your new bot in Telegram and send it any message.
4. [ ] In the app's folder run `npm run telegram-setup`. It prints your chat ID. If it prints more than one, somebody else wrote to your bot: take your own.
5. [ ] Put that number in `.env` as `TELEGRAM_CHAT_ID` and restart the app.
6. [ ] In Settings, under Alerts, press "Send a test alert". It arrives within a few seconds.
7. [ ] On the next market day a morning message comes at 09:00 and the day summary at 15:40. Alerts stop when the computer is off, asleep or offline.

## First day with scan, filings and time machine
Built on stand-ins for Kite and the NSE.

1. [ ] After 15:45, with that day's Zerodha login, open Scan. About 200 stocks were asked and few failed. Compare the close of two of them with the Kite app.
2. [ ] On Today, "Filings for your watchlist" has a time of reading and no warning. Compare one filing with the NSE's page.
3. [ ] After the next close the app saves one-minute prices of your stocks. From then on a stock trade shows its time machine, or the reason why not.
4. [ ] "Keep room in the daily loss limit" (G12) and the results-day test (T3) are off. Switch them on only if you want them. Nobody knows whether they help.

## Before LIVE
LIVE places real orders and can lose real money. It was tested only against a mock Kite server, never with a real order. It is off until you do every step.

1. [ ] Finish the PAPER list above. Let PAPER run until it has 10 days with a closed trade, 30 closed trades and a profit after charges, all with the entry rules, stop-loss and target you will use in LIVE (L4, D56). Trades made under a PAPER test do not count, and no test may be on (O13). Stock trades count only when made with the hourly profit check switched as it is now (O15). Trades from before 28 Dec 2026 do not count. Then open Results and look at PAPER. With a LIVE capital of ₹50,000 or less you can skip this step (D93): LIVE then trades stocks only, and nothing has shown that the rules make money. Pick one set of strategy values and turn PAPER tests off in any case.
2. [ ] In the Kite app settings, register the static IP of your server. Zerodha refuses orders from any other address.
3. [ ] In the Kite app settings, set the postback URL to `https://YOUR-ADDRESS/kite/postback`.
4. [ ] On Connect, enter your static IP.
5. [ ] In Settings, fill in LIVE limits and save (L3). Start with the smallest amounts you can. LIVE also asks for a weekly and a total loss limit. On a day with LIVE trades you can only make these limits stricter (D57). The four stop-loss and target values are copied from PAPER, so check them too.
6. [ ] Check `config/charges.json` again and put today's date in `verified_on`. It is good for 90 days (L2).
7. [ ] Set `LIVE_TRADING_ENABLED=true` in `.env` on the server and restart (L1). Never commit `.env`.
8. [ ] Do not trade intraday by hand in this Zerodha account while LIVE is on. The app would see a mismatch and stop opening trades (D34).

Every LIVE day: log in to Zerodha (L6), press "Check the server address" on Connect (L5), type the phrase in Settings (L7). LIVE ends at 06:00.

## First LIVE day (watch it, with the Kite app open)
These are guesses from the docs that no test here can prove. Stop with the kill switch if one is wrong, and write down what you saw.

1. [ ] The entry appears in Kite as LIMIT, MIS, with a tag that starts with TP.
2. [ ] Within a few seconds of the fill, a stop-loss (SL) order for the same quantity is open.
3. [ ] After a partial fill, the stop-loss order grows to the filled quantity.
4. [ ] No red "do not agree" banner appears while nothing is wrong.
5. [ ] The kill switch cancels the stop-loss order first, then sells at MARKET with market protection, and Kite accepts it.
6. [ ] At 15:10 nothing is open and no order is left.
7. [ ] The results match the contract note from Zerodha, charges included.
8. [ ] If the app is ever down with a trade open, close the trade in the Kite app yourself.

To switch LIVE off for good: empty `LIVE_TRADING_ENABLED` and restart.
