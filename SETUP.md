# Canopy — Setup Guide

This walks you through getting Canopy running and making it yours. It assumes
you're comfortable opening a terminal and editing a text file, but not much more.
Budget about an hour the first time.

---

## 1. Install Node.js 22

Canopy needs **Node.js 22 LTS**. Not 20, not the newest odd-numbered release —
22. (One of Canopy's libraries, `better-sqlite3`, only ships ready-to-use builds
for supported LTS versions.)

- **Mac (Homebrew):** `brew install node@22`
- **Windows / Linux:** download the "22 LTS" installer from
  [nodejs.org](https://nodejs.org), or use a version manager (`nvm install 22`).

Check it worked:

```bash
node --version    # should print v22.x.x
```

---

## 2. Get the code & install

```bash
git clone <the-repo-url> canopy
cd canopy
npm install
```

`npm install` compiles `better-sqlite3` for your machine — if it errors, you're
almost always on the wrong Node version (see step 1).

---

## 3. Create your `.env`

```bash
cp .env.example .env
```

Open `.env` in any text editor. At minimum, set your **location** so weather and
local data are right for you:

```
CANOPY_LOCATION_NAME=Your City, ST
CANOPY_LATITUDE=27.95
CANOPY_LONGITUDE=-82.46
CANOPY_TIMEZONE=America/New_York
```

(Find your lat/long by searching "my coordinates" or right-clicking your spot in
Google Maps.)

Everything else in `.env` is API keys — all optional. **Canopy runs fine with
zero keys**; sections you haven't got a key for just say "needs KEY." Add them as
you go. See [section 6](#6-api-keys--what-each-one-unlocks) for the full rundown.

---

## 4. Initialize the database & start

```bash
npm run init-db    # creates data/canopy.db (safe to re-run anytime)
npm start          # starts the server
```

Open **http://localhost:3000**. You should see the dashboard, pre-loaded with
example data. If the page loads, you're running.

> `npm start` runs in the foreground (closing the terminal stops it). To keep it
> running for real, see [section 7](#7-keeping-it-running).

---

## 5. Make the data yours

Canopy ships with the original author's example data so you're not staring at an
empty shell. Here's how to replace each piece — **all of this is done in the app's
UI, no code editing needed:**

- **Quests** (the habit tracker): open the **Quest System** page → tap **✎ edit**
  on any tab (Daily / Weekly / Monthly). Add, edit, or delete quests, set their
  difficulty/XP/skill. Delete the examples and add your own.
- **Goals**: Quest System → **Goals** tab → edit mode. (There's also a separate
  financial Goals widget on the dashboard, editable in **Settings**.)
- **Rewards**: Quest System → **Rewards** tab → edit mode.
- **Watchlist & portfolio** (markets): **Trading & Finance** page, or **Settings**
  → there's a CSV import for bulk watchlist/quote loading.
- **Sports teams**: this one currently lives in the seed files. To follow your own
  teams, see [section 8](#8-changing-your-sports-teams).
- **Bills, habits**: editable on their respective pages / Settings.

Your changes write to `data/canopy.db`, which is yours alone and never leaves your
machine.

> **Want a totally clean slate instead?** Stop the server, delete `data/canopy.db`
> (and the `-wal`/`-shm` files if present), edit the seed files to taste, then run
> `npm run init-db` again. But honestly — editing through the UI is easier.

---

## 6. API keys — what each one unlocks

All free. All optional. Add the ones you want; skip the rest.

| Key in `.env` | Unlocks | Where to get it (all free) |
|---|---|---|
| `OPENWEATHERMAP_API_KEY` | Weather card + Morning Briefing weather | openweathermap.org/api |
| `FINNHUB_API_KEY` | Stock quotes (watchlist, portfolio) | finnhub.io |
| `NEWSAPI_KEY` | Market & industry news | newsapi.org |
| `NASA_API_KEY` | Discover page (APOD, asteroids, etc.) | api.nasa.gov (instant) |
| `EIA_API_KEY` | Gas-price card | eia.gov/opendata/register.php |
| `ANTHROPIC_API_KEY` | Morning Briefing's written summary + recipe parsing | console.anthropic.com |

Notes:
- **Crypto, the ISS tracker, earthquakes, NWS weather/alerts, tides, F1 (Jolpica),
  and the OpenF1 race page need no key at all** — they're already on.
- The **Anthropic** key is the only one that can cost money (pennies). If you add
  it, set a low monthly spend limit in the Anthropic console to be safe. Leave it
  blank and the Briefing simply won't write its prose summary.
- After editing `.env`, **restart** Canopy for it to pick up the changes.
- Check what's working any time on the **System** page → fetcher health, which
  shows each fetcher's status and flags missing keys.

### Optional: live F1 data (OpenF1)

The **Race Weekend** page uses [OpenF1](https://openf1.org). Historical and recent
sessions are **free, no key**. Live data *during* a session (the timing ticking in
real time) needs OpenF1's €9.90/month sponsor tier. If you want it, subscribe on
their site and add the key to `.env` as `OPENF1_API_KEY` — the page is already
built to use it. Without it, the page shows the most recent completed session,
which is free.

---

## 7. Keeping it running

`npm start` stops when you close the terminal. To keep Canopy up:

- **Simplest (any OS):** leave a terminal window open running `npm start`. Fine
  for trying it out.
- **Mac:** the repo's `ops/` folder has a launchd setup (a background service that
  starts on boot). See the scripts there. The original author restarts it with:
  `launchctl kickstart -k gui/$(id -u)/ai.canopy.backend`.
- **Linux:** use a `systemd` user service, or `pm2` (`npm i -g pm2 && pm2 start
  "npm start" --name canopy`).
- **Windows:** `pm2` works well (`npm i -g pm2`), or run it as a scheduled task.
  The Mac-specific scripts in `ops/` won't apply to you.

The host machine has to be **awake** for the dashboard to be reachable. A sleeping
laptop = an unreachable dashboard. An always-on mini PC or an old desktop is ideal.

---

## 8. Changing your sports teams

Team selection currently lives in the seed files (this is the one bit not yet
editable in the UI). To follow your own teams:

1. Open `backend/schema-c5.sql` — find the `INSERT INTO sports_teams` block. Each
   row is `(id, sport, league, espn_team_id, display_name, short_name, priority,
   kind, display_order)`. Swap in your teams. The `espn_team_id` is the team's
   abbreviation for most leagues (e.g. `dal` for the Dallas Cowboys) — find it in
   the team's ESPN.com URL.
2. `backend/schema-c19.sql` adds Mercedes for F1 — change or remove as you like.
3. Then reset the teams: easiest is a fresh `data/canopy.db` (delete it and re-run
   `npm run init-db`), which re-seeds from your edited files.

If that's more than you want to tackle, just leave the example teams — the rest of
the app works regardless.

---

## 9. Reaching it from your phone

Canopy is a web app, so any device on the same network can open it in a browser.
The clean way to reach it from anywhere (not just home Wi-Fi) is
[Tailscale](https://tailscale.com):

1. Install Tailscale on the host machine and on your phone, signed into the **same
   account** on both.
2. Find the host's Tailscale IP (looks like `100.x.x.x`) in the Tailscale app.
3. On your phone's browser, go to `http://100.x.x.x:3000`.

Two gotchas that trip people up: make sure it's `http://` (not auto-upgraded to
`https://`), and don't forget the `:3000`.

---

## Troubleshooting

- **`npm install` fails on better-sqlite3** → wrong Node version. Use Node 22 (step 1).
- **Page won't load** → is `npm start` actually running? Is the host awake? Try
  `http://localhost:3000` directly on the host first.
- **A section says "needs KEY"** → that's normal; add the key (section 6) and restart.
- **Want to see what's broken** → the **System** page shows every fetcher's health.
- **Reset everything** → stop the server, delete `data/canopy.db*`, `npm run init-db`.
