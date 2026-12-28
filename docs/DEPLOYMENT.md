# Deployment guide

One small server, one static IP, HTTPS. The steps use Ubuntu 24.04. Replace `trade.example.com` with your own address.

**What was tried:** the install, build, start, HTTPS login, live feed, postback address and clean stop were rehearsed in the build container, with Caddy 2.11.9 and Node.js 26.15.1. The service file passed `systemd-analyze verify`. **Not tried:** a rented server, a public certificate, the service running under systemd, and a real Zerodha account.

## 1. What you need
- A server with 1 GB of memory or more and a **static IPv4 address** that is yours alone. A shared or changing outgoing address does not work for LIVE. A server in India (Mumbai) keeps the delay to Zerodha short.
- A domain name, with an A record that points to that address. Add no AAAA record.
- The Kite Connect app from `docs/OWNER_CHECKLIST.md`.

## 2. Prepare the server
```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git curl xz-utils sqlite3 ufw unattended-upgrades
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
timedatectl
```
`timedatectl` must say "System clock synchronized: yes". Every trading time depends on this clock. Log in with an SSH key and turn password login off. Never open port 8080.

## 3. Install Node.js
```bash
cd /tmp
curl -fsSLO https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-x64.tar.xz
curl -fsSL https://nodejs.org/dist/v26.15.1/SHASUMS256.txt | grep ' node-v26.15.1-linux-x64.tar.xz$' | sha256sum -c
sudo tar -xJf node-v26.15.1-linux-x64.tar.xz -C /usr/local --strip-components=1
node --version
```
Go on only if the check says OK. On an ARM server, use `linux-arm64`. Look on nodejs.org for a newer 26.x with security fixes.

## 4. Install TradePilot
The code belongs to root, so the running app cannot change it.
```bash
sudo useradd --system --home-dir /var/lib/tradepilot --shell /usr/sbin/nologin tradepilot
sudo git clone https://github.com/s123dive-web/trade-pilot.git /opt/tradepilot
cd /opt/tradepilot
sudo npm ci && sudo npm run build && sudo npm prune --omit=dev
```
If the code is not on `main` yet, switch to its branch before `npm ci`: `sudo git checkout BRANCH-NAME`.

## 5. Settings
```bash
cd /opt/tradepilot
sudo cp .env.example .env
sudo chown root:tradepilot .env && sudo chmod 640 .env
npm run hash-password
npm run make-keys
sudo nano .env
```
- Paste the line and the two keys that the commands print, and your Kite key and secret.
- Set `PUBLIC_ORIGIN=https://trade.example.com`. Leave `HOST`, `PORT` and `DATA_DIR` empty. Leave `LIVE_TRADING_ENABLED` empty.
- `config/charges.json` and `config/holidays.json` are filled in (D43). Compare them with the official pages before you rely on them.
- Keep a copy of `.env` in a password manager, never in Git or chat.

## 6. Start it
```bash
sudo cp deploy/tradepilot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now tradepilot
systemctl status tradepilot
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/api/state
```
The last line must print `401`: the app runs and wants a login. If not, read `sudo journalctl -u tradepilot -n 50`.

The service uses IPv4 only. Zerodha knows your server by one IPv4 address, and an order sent over IPv6 would be refused.

## 7. HTTPS
```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
sudo cp /opt/tradepilot/deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```
Caddy gets and renews the certificate by itself. Do not turn on access logs: the Zerodha login comes back with a one-time token in the address.

Open `https://trade.example.com` on your phone and log in. Then follow `docs/OWNER_CHECKLIST.md`.

## 8. Backup
The journal and results are in `/var/lib/tradepilot/tradepilot.db`. The app copies them once a day after 15:35 to `/var/lib/tradepilot/backups` and keeps the newest 30 (D58). Connect shows the last copy. To use another folder, set `BACKUP_DIR` in `.env` and restart.

Once a week, copy the newest file off the server, because a copy on the same disk is lost with it. Do not copy `tradepilot.db` itself while the app runs. The copies hold no login, so after a restore you log in again. To restore: stop the service, move the old `tradepilot.db`, `-wal` and `-shm` files away, put the backup in place as `tradepilot.db`, run `sudo chown tradepilot:tradepilot` on it, and start.

Never restore an old backup while a LIVE trade is open: the app would not know that trade.

## 9. Update
Only after 15:30 with no trade open.
```bash
cd /opt/tradepilot
sudo git rev-parse HEAD            # write this down, it is the way back
sudo git pull
sudo npm ci && sudo npm run build && sudo npm prune --omit=dev
sudo systemctl restart tradepilot
```
If `git pull` refuses because you changed a file in `config/`: copy that file to a safe place, run `sudo git checkout config/`, pull again, and enter your values again.

To go back: `sudo git checkout THE-OLD-COMMIT`, then the last two lines again.

## 10. When something goes wrong
| What you see | What it means | What to do |
|---|---|---|
| The page does not open, and a LIVE trade is open | The stop-loss order rests at Zerodha and still works. The target and the 15:10 exit do not | Close the trade in the Kite app now. Then look at the server |
| "A real position may still be open" | The Zerodha login ended, so the app cannot act | Log in on Connect, or close it in the Kite app |
| "TradePilot and Zerodha do not agree" | The two lists differ. No new trades start | Compare with the order book in the Kite app. See D34 and D35 |
| "Live prices have stopped" | The price line dropped. The app reconnects by itself. The stop-loss order does not depend on it | If it stays longer than a minute, check the server's network |
| The kill switch went on by itself | A stop-loss order was refused twice, or an order limit was reached | Read the reason on Today before you turn it off |
| The server restarts again and again | `sudo journalctl -u tradepilot -n 50` names the reason | Often a missing value in `.env` |
| You think a key leaked | | Set `LIVE_TRADING_ENABLED` empty, make a new API secret on developers.kite.trade, run `make-keys` again, restart |

`sudo journalctl -u tradepilot -f` shows the log. It never holds tokens, keys or your user ID.
