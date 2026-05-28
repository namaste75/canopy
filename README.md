# Canopy

A personal command-center dashboard — weather, markets, sports, news, a gamified
habit/quest system, recipes, smart-home control, and more — that runs on your own
machine and is reachable from any device on your network.

Built with Node.js + Express + SQLite. No cloud, no account, no subscription:
your data lives in a single local SQLite file that never leaves your machine.

> **Heads up — this is a personal project, shared as a starting point.**
> It was built for one person's setup (a Mac, reachable over Tailscale). It's
> very much usable by others, but it's a *codebase to make your own*, not a
> polished install-and-go product. Expect to spend an hour getting it running
> and swapping the example data (quests, goals, teams) for your own. The
> [SETUP.md](./SETUP.md) walks you through all of it.

---

## What's inside

- **Dashboard** — portfolio, weather, gas prices, a rotating quote, quest snapshot,
  next sports game, "on this day," upcoming bills, goals.
- **Morning Briefing** — an LLM-written daily summary (optional, needs an Anthropic key).
- **Trading & Finance** — watchlist, portfolio positions, net-worth tracking.
- **Quest System** — a full RPG-style habit tracker: daily/weekly/monthly quests,
  XP, levels, skills, streaks, badges, rewards, goals, and a living character emblem.
- **Sports Hub** — your teams' scores, standings, news; F1 driver/constructor standings.
- **Race Weekend** — live(-ish) F1 timing tower with sector colors, Mercedes focus,
  race control, and weather (powered by the free OpenF1 API).
- **Discover** — NASA APOD, ISS tracker, asteroids, moon phase, earthquakes, and more.
- **Weather & Safety** — NWS forecast/alerts, hurricane tracking, tides, air quality.
- **Recipes** — save recipes from URLs (JSON-LD + optional LLM parsing).
- **Lights** — Philips Hue control via your local Bridge.
- **Solari Board** — a split-flap "departure board" ambient display.
- **Settings / System** — fetcher health, API-key status, diagnostics.

Most features degrade gracefully: if you haven't added a given API key, that
section simply shows "needs KEY" instead of breaking.

---

## Requirements

- **Node.js 22 LTS** (important — `better-sqlite3` needs a supported Node; newer
  odd-numbered Node versions may not have a prebuilt binary).
- A computer that can stay awake to host it (Mac, Windows, or Linux).
- Optional: [Tailscale](https://tailscale.com) to reach it securely from other devices.

---

## Quick start

```bash
# 1. Clone the repo
git clone <your-repo-url> canopy && cd canopy

# 2. Install dependencies
npm install

# 3. Create your environment file from the template
cp .env.example .env
#    (then edit .env — see SETUP.md for what each key unlocks)

# 4. Initialize the database (creates data/canopy.db with example data)
npm run init-db

# 5. Start it
npm start
```

Then open **http://localhost:3000**.

That's the 60-second version. **[SETUP.md](./SETUP.md) is the real guide** — it
covers API keys, making the data your own (your quests, watchlist, teams, goals),
keeping it running, and reaching it from your phone.

---

## A note on the example data

When you first run it, the dashboard is pre-populated with **generic example
data** — sample quests, goals, sports teams, and a watchlist. **This is
intentional**: a populated dashboard is easier to learn from than an empty one.
Everything is editable in the UI (add/edit/delete quests, goals, watchlist items,
teams, etc.). SETUP.md shows you how to swap it all for your own.

Your private data — portfolio values, quest completions, anything you enter — lives
in `data/canopy.db`, which is **gitignored and never committed**. The same goes for
your `.env` (API keys). You can share this repo without leaking either.

---

## Tech notes

- **Backend**: Express serves a JSON API + the static frontend. SQLite via
  `better-sqlite3`. Background data fetchers run on `node-cron` schedules.
- **Frontend**: vanilla HTML/CSS/JS, no build step. Each page is a single file.
- **Database**: schema migrations live in `backend/schema*.sql`, applied in order
  by `npm run init-db` (idempotent — safe to re-run).
- **Platform**: developed on macOS. The app itself is cross-platform; only the
  "run it as a background service" step differs by OS (see SETUP.md).

---

## License / sharing

This is a personal project shared informally. Do what you like with it for your
own personal use. It bundles no warranty and isn't affiliated with any of the
data providers it talks to (NASA, NWS, ESPN, OpenF1, Philips Hue, etc.) — please
respect each provider's terms and rate limits.
