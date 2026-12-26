# Owner checklist

Things only you can do. Nothing here has been tried on a real Zerodha account.

## Before PAPER
1. [ ] Create a Kite Connect app at developers.kite.trade. Check the current price there. Live prices and historical candles need the paid data plan.
2. [ ] Rent a small server and put HTTPS in front of the app. A static IP is needed only for LIVE.
3. [ ] In the Kite app settings, set the redirect URL to `https://YOUR-ADDRESS/kite/callback`.
4. [ ] On the server: copy `.env.example` to `.env`, run `npm run hash-password` and `npm run make-keys`, and fill in the values. Never commit `.env`.
5. [ ] Fill `config/charges.json` from zerodha.com/charges, with today's date in `verified_on`.
6. [ ] Fill `config/holidays.json` from the NSE and BSE holiday lists, with the dates it covers.
7. [ ] In Settings, add your stocks and choose the indices to watch.
8. [ ] Restart the server after changing any file in `config/` or `.env`.

## First PAPER day (manual, on your real Zerodha account)
The build was tested only against a mock Kite server written from the docs. Tick each item on a trading day and write down anything that differs.

1. [ ] Before 09:15, open Connect. Charges and Holidays both say "Ready".
2. [ ] In Settings, switch the mode to PAPER. The badge says PAPER and "Paper results, not real".
3. [ ] Press "Log in to Zerodha". You land on Zerodha's own page (`kite.zerodha.com`). Check the address before you type anything.
4. [ ] After login you come back to Connect. It shows the last 2 characters of your user ID and an end time of 06:00 tomorrow. The address bar no longer holds a `request_token`.
5. [ ] Live prices say "Connected" and the number of instruments matches your watchlist.
6. [ ] Today shows a line in the feed for every 15-minute candle problem. After 09:30:05 the chart has a first candle. Compare two candles with the Kite chart: open, high, low, close.
7. [ ] If the feed says "candle did not arrive in time", Kite publishes later than D14 assumes. Note how often it happens. Do not work around it.
8. [ ] For an index trade, compare the contract with Kite: expiry not today, strike nearest to the index, quantity a multiple of the lot size.
9. [ ] For a closed trade, compare the charges with Zerodha's brokerage calculator for the same prices and quantity.
10. [ ] Press the kill switch with a PAPER trade open. The trade closes and new ones are blocked. Turn it off again.
11. [ ] At 15:10 nothing is open. In the Kite app, your order book has **no** order from TradePilot.
12. [ ] After 06:00 the next day, Connect asks for a new login.
13. [ ] On Connect, press "Check the server address". It matches the static IP of your server (needed only for LIVE).

## AI explainer (optional)
Tested only with a stand-in for the AI, never with a real key.

1. [ ] Put your own key in `.env` as `ANTHROPIC_API_KEY` and restart. Your AI provider charges for each call; check its current prices.
2. [ ] In Settings, open "AI explainer", pick a model, tick "Use AI for explanations" and save.
3. [ ] Play REPLAY once. Rows on the Journal screen say "AI-written" with the plain reason under them.

## Before LIVE
Not built yet (phase P6). Do not set `LIVE_TRADING_ENABLED`.
