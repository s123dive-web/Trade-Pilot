# TradePilot

A personal, rules-based trading app for one owner's own Zerodha account. Rules decide, a journal explains every decision, and AI (optional) only rewrites the explanation.

**The strategy is unproven. This software can lose money. Nothing here is investment advice.**

| Mode | Prices | Money | Status |
|---|---|---|---|
| REPLAY | Made-up sample candles | None | Built |
| PAPER | Live prices from Kite Connect | Virtual | Built, tested only against a mock Kite server |
| LIVE | Live prices | Real | Built, off by default, tested only against a mock Kite server. Never tried with a real order |

## Run it
Needs Node.js 26 LTS (24.12 or later also works).

```bash
npm install
cp .env.example .env
npm run hash-password   # paste the line it prints into .env
npm run make-keys       # paste both lines into .env
npm run build
npm start               # http://localhost:8080
```

`npm start` keeps the app running: if it stops by a fault, it starts again by itself. Ctrl+C or closing the window stops it. On Windows, `npm run autostart` also starts it each time you sign in (`npm run autostart -- off` undoes that).

REPLAY needs nothing else. For PAPER, and for alerts through your own Telegram bot, follow `docs/OWNER_CHECKLIST.md`.

Kite Connect pricing: check on developers.kite.trade.

## Check it
`npm run verify` runs typecheck, lint, unit tests, end-to-end tests at 360×800 and a secret scan. On a new machine, run `npx playwright install chromium` once first.

## Read more
- `docs/DEPLOYMENT.md`: how to run it on a small server, back it up and what to do when something breaks
- `docs/SPEC.md`: the full specification and every requirement ID
- `docs/DECISIONS.md`: gaps in the spec and how they were settled
- `docs/reports/`: what was built and proved in each phase
