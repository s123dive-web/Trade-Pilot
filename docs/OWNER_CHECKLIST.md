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
