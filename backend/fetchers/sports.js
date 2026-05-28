/**
 * Sports fetcher — ESPN public "site" API (undocumented, no key required).
 *
 * Endpoint patterns used:
 *   Team schedule:
 *     https://site.api.espn.com/apis/site/v2/sports/{sport}/{league}/teams/{teamId}/schedule
 *   League scoreboard (for F1, golf, UFC where "my team" doesn't apply):
 *     https://site.api.espn.com/apis/site/v2/sports/{sport}/{league}/scoreboard
 *
 * IMPORTANT: These endpoints are unofficial. ESPN can change the JSON shape
 * without notice. This fetcher is written defensively — every field access
 * is guarded, and a parse failure on one team logs and continues rather than
 * crashing the run. If ESPN changes something, the fetcher logs what it saw
 * so we can adapt.
 *
 * Schedule: every 30 minutes. Sports data doesn't move minute-to-minute for
 * a personal dashboard, and during live games a 30-min refresh is plenty.
 */

import { register, nowSec } from './index.js';

const NAME = 'sports';
const BASE = 'https://site.api.espn.com/apis/site/v2/sports';

/**
 * ESPN returns competitor scores in inconsistent shapes depending on the
 * endpoint and sport:
 *   - scoreboard endpoint: competitor.score = "27" (string)
 *   - schedule endpoint:   competitor.score = { value: 27, displayValue: "27" } (object)
 *   - sometimes:           competitor.score = 27 (number)
 * This normalizes all of them to a finite number, or null if unparseable.
 */
function extractScore(competitor) {
  const s = competitor?.score;
  if (s == null) return null;
  if (typeof s === 'number') return Number.isFinite(s) ? s : null;
  if (typeof s === 'string') {
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof s === 'object') {
    const v = s.value ?? s.displayValue;
    const n = typeof v === 'number' ? v : parseInt(v, 10);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

register({
  name: NAME,
  schedule: '*/30 * * * *',          // every 30 minutes
  requires: [],                       // ESPN needs no API key
  enabledBy: 'FETCHER_SPORTS_ENABLED',

  async run(db, log) {
    const teams = db.prepare(`SELECT * FROM sports_teams WHERE active=1 ORDER BY display_order`).all();
    if (teams.length === 0) {
      return { records_written: 0, message: 'no teams configured' };
    }

    const upsertGame = db.prepare(`
      INSERT INTO sports_games
        (team_id, espn_event_id, state, start_ts, status_detail,
         home_name, home_abbr, home_score, home_is_mine,
         away_name, away_abbr, away_score, away_is_mine,
         event_name, event_summary, result_for_me, fetched_at)
      VALUES
        (@team_id, @espn_event_id, @state, @start_ts, @status_detail,
         @home_name, @home_abbr, @home_score, @home_is_mine,
         @away_name, @away_abbr, @away_score, @away_is_mine,
         @event_name, @event_summary, @result_for_me, @fetched_at)
      ON CONFLICT(team_id, espn_event_id) DO UPDATE SET
        state=excluded.state, start_ts=excluded.start_ts, status_detail=excluded.status_detail,
        home_name=excluded.home_name, home_abbr=excluded.home_abbr, home_score=excluded.home_score, home_is_mine=excluded.home_is_mine,
        away_name=excluded.away_name, away_abbr=excluded.away_abbr, away_score=excluded.away_score, away_is_mine=excluded.away_is_mine,
        event_name=excluded.event_name, event_summary=excluded.event_summary,
        result_for_me=excluded.result_for_me, fetched_at=excluded.fetched_at
    `);

    let written = 0;
    const errors = [];

    // Prepared statements for standings + news caches (C19).
    db.prepare('DELETE FROM sports_standings').run(); // standings are a fresh snapshot each run
    const insStanding = db.prepare(`
      INSERT INTO sports_standings (team_id, scope, rank, entity_name, entity_abbr, is_mine, wins, losses, ties, points, detail, display_order, fetched_at)
      VALUES (@team_id, @scope, @rank, @entity_name, @entity_abbr, @is_mine, @wins, @losses, @ties, @points, @detail, @display_order, @fetched_at)
    `);
    const insNews = db.prepare(`
      INSERT INTO sports_news (team_id, headline, description, published, link, fetched_at)
      VALUES (@team_id, @headline, @description, @published, @link, @fetched_at)
      ON CONFLICT(team_id, headline) DO UPDATE SET fetched_at=excluded.fetched_at
    `);

    for (const team of teams) {
      try {
        const games = team.kind === 'team'
          ? await fetchTeamGames(team, log)
          : await fetchLeagueGames(team, log);

        for (const g of games) {
          upsertGame.run({ team_id: team.id, fetched_at: nowSec(), ...g });
          written++;
        }

        // Standings (best-effort, never fails the whole run).
        try {
          const standings = await fetchStandings(team, log);
          for (const s of standings) insStanding.run({ team_id: team.id, fetched_at: nowSec(), ...s });
        } catch (e) { log(`standings ${team.id}: ${e.message}`); }

        // F1 last-race result (best-effort) — stored in settings as JSON.
        if (team.kind === 'constructor' || team.league === 'f1') {
          try {
            const lastRace = await fetchF1LastRace();
            if (lastRace) {
              db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, strftime('%s','now'))
                          ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
                .run(`f1_last_race_${team.id}`, JSON.stringify(lastRace));
            }
          } catch (e) { log(`f1 last race ${team.id}: ${e.message}`); }
        }

        // News (best-effort).
        try {
          const news = await fetchTeamNews(team, log);
          for (const n of news) insNews.run({ team_id: team.id, fetched_at: nowSec(), ...n });
        } catch (e) { log(`news ${team.id}: ${e.message}`); }

      } catch (err) {
        errors.push(`${team.id}: ${err.message}`);
        log(`error on ${team.id}: ${err.message}`);
      }
      // Be polite to ESPN.
      await new Promise(r => setTimeout(r, 200));
    }

    // Prune old news.
    db.prepare(`DELETE FROM sports_news WHERE fetched_at < ?`).run(nowSec() - 14 * 86400);

    // Prune games older than 30 days to keep the table lean.
    const cutoff = nowSec() - (30 * 86400);
    db.prepare(`DELETE FROM sports_games WHERE start_ts IS NOT NULL AND start_ts < ?`).run(cutoff);

    const msg = errors.length
      ? `${written} games; ${errors.length} team errors`
      : `${written} games across ${teams.length} teams`;
    return { records_written: written, message: msg };
  },
});

// ───────── team sports (NFL, NBA, MLB, CFB) ─────────

async function fetchTeamGames(team, log) {
  const url = `${BASE}/${team.sport}/${team.league}/teams/${team.espn_team_id}/schedule`;
  const resp = await fetch(url, { headers: { 'User-Agent': 'Canopy/1.0' } });
  if (!resp.ok) throw new Error(`schedule ${resp.status}`);
  const data = await resp.json();

  const events = Array.isArray(data?.events) ? data.events : [];
  if (events.length === 0) {
    log(`${team.id}: no events in schedule (off-season?)`);
    return [];
  }

  // Sort events by date; find latest completed (post) and next upcoming (pre/in).
  const parsed = events.map(ev => parseTeamEvent(ev, team)).filter(Boolean);
  parsed.sort((a, b) => (a.start_ts || 0) - (b.start_ts || 0));

  const now = nowSec();
  const completed = parsed.filter(g => g.state === 'post');
  const upcoming = parsed.filter(g => g.state !== 'post' && (g.start_ts || 0) >= now - 14400); // include in-progress + games starting within last 4h

  const out = [];
  if (completed.length) out.push(completed[completed.length - 1]); // most recent result
  if (upcoming.length) out.push(upcoming[0]);                       // next game
  return out;
}

function parseTeamEvent(ev, team) {
  try {
    const comp = ev?.competitions?.[0];
    if (!comp) return null;

    const competitors = comp.competitors || [];
    const home = competitors.find(c => c.homeAway === 'home');
    const away = competitors.find(c => c.homeAway === 'away');
    if (!home || !away) return null;

    const stateRaw = comp?.status?.type?.state || ev?.status?.type?.state || 'pre';
    const state = stateRaw === 'post' ? 'post' : stateRaw === 'in' ? 'in' : 'pre';
    const statusDetail = comp?.status?.type?.shortDetail || comp?.status?.type?.detail || '';

    const startTs = ev?.date ? Math.floor(new Date(ev.date).getTime() / 1000) : null;

    const homeName = home?.team?.displayName || home?.team?.name || '';
    const awayName = away?.team?.displayName || away?.team?.name || '';
    const homeAbbr = home?.team?.abbreviation || '';
    const awayAbbr = away?.team?.abbreviation || '';
    const homeScore = extractScore(home);
    const awayScore = extractScore(away);

    // Which competitor is "mine"? Match by abbreviation or id.
    const myAbbr = (team.espn_team_id || '').toLowerCase();
    const homeIsMine = (homeAbbr.toLowerCase() === myAbbr || String(home?.team?.id) === team.espn_team_id) ? 1 : 0;
    const awayIsMine = (awayAbbr.toLowerCase() === myAbbr || String(away?.team?.id) === team.espn_team_id) ? 1 : 0;

    // Determine W/L/T for completed games — only when BOTH scores are real numbers.
    let resultForMe = null;
    if (state === 'post' && Number.isFinite(homeScore) && Number.isFinite(awayScore)) {
      const myScore = homeIsMine ? homeScore : awayIsMine ? awayScore : null;
      const oppScore = homeIsMine ? awayScore : awayIsMine ? homeScore : null;
      if (myScore != null && oppScore != null) {
        resultForMe = myScore > oppScore ? 'W' : myScore < oppScore ? 'L' : 'T';
      }
    }

    return {
      espn_event_id: String(ev?.id || comp?.id || `${team.id}-${startTs}`),
      state, start_ts: startTs, status_detail: statusDetail,
      home_name: homeName, home_abbr: homeAbbr, home_score: homeScore, home_is_mine: homeIsMine,
      away_name: awayName, away_abbr: awayAbbr, away_score: awayScore, away_is_mine: awayIsMine,
      event_name: null, event_summary: null, result_for_me: resultForMe,
    };
  } catch {
    return null;
  }
}

// ───────── league sports (F1, golf, UFC) ─────────

async function fetchLeagueGames(team, log) {
  const url = `${BASE}/${team.sport}/${team.league}/scoreboard`;
  const resp = await fetch(url, { headers: { 'User-Agent': 'Canopy/1.0' } });
  if (!resp.ok) throw new Error(`scoreboard ${resp.status}`);
  const data = await resp.json();

  const events = Array.isArray(data?.events) ? data.events : [];
  if (events.length === 0) {
    log(`${team.id}: no events on scoreboard`);
    return [];
  }

  const parsed = events.map(ev => parseLeagueEvent(ev, team)).filter(Boolean);
  parsed.sort((a, b) => (a.start_ts || 0) - (b.start_ts || 0));

  const now = nowSec();
  const completed = parsed.filter(g => g.state === 'post');
  const upcoming = parsed.filter(g => g.state !== 'post' && (g.start_ts || 0) >= now - 86400);

  const out = [];
  if (completed.length) out.push(completed[completed.length - 1]);
  if (upcoming.length) out.push(upcoming[0]);
  return out;
}

function parseLeagueEvent(ev, team) {
  try {
    const name = ev?.name || ev?.shortName || 'Event';
    const stateRaw = ev?.status?.type?.state || ev?.competitions?.[0]?.status?.type?.state || 'pre';
    const state = stateRaw === 'post' ? 'post' : stateRaw === 'in' ? 'in' : 'pre';
    const statusDetail = ev?.status?.type?.shortDetail || ev?.status?.type?.detail || '';
    const startTs = ev?.date ? Math.floor(new Date(ev.date).getTime() / 1000) : null;

    // Try to extract a leader / winner summary from competitors.
    let summary = '';
    const comp = ev?.competitions?.[0];
    const competitors = comp?.competitors || [];
    if (competitors.length) {
      // For racing/golf, competitors are usually sorted by position. Take top 3.
      const sorted = [...competitors].sort((a, b) => {
        const pa = parseInt(a?.order ?? a?.curatedRank?.current ?? 999);
        const pb = parseInt(b?.order ?? b?.curatedRank?.current ?? 999);
        return pa - pb;
      });
      const top = sorted.slice(0, 3).map(c => {
        const who = c?.athlete?.displayName || c?.athlete?.shortName || c?.team?.displayName || c?.displayName || '?';
        return who;
      });
      if (state === 'post') summary = `Winner: ${top[0] || '?'}`;
      else if (top.length) summary = `Field: ${top.join(', ')}`;
    }

    return {
      espn_event_id: String(ev?.id || `${team.id}-${startTs}`),
      state, start_ts: startTs, status_detail: statusDetail,
      home_name: null, home_abbr: null, home_score: null, home_is_mine: 0,
      away_name: null, away_abbr: null, away_score: null, away_is_mine: 0,
      event_name: name, event_summary: summary, result_for_me: null,
    };
  } catch {
    return null;
  }
}

// ───────── standings (C19) ─────────
// Team sports: ESPN standings endpoint. F1/constructor: driver+constructor standings.
async function fetchStandings(team, log) {
  const nowSec = () => Math.floor(Date.now() / 1000);
  if (team.kind === 'constructor' || team.league === 'f1') {
    return await fetchF1Standings(team);
  }
  if (team.kind !== 'team') return [];

  // ESPN standings: site.api.espn.com .../{sport}/{league}/standings
  const url = `${BASE}/${team.sport}/${team.league}/standings`;
  const resp = await fetch(url, { headers: { 'User-Agent': 'Canopy/1.0' } });
  if (!resp.ok) throw new Error(`standings ${resp.status}`);
  const data = await resp.json();

  // ESPN nests standings under children[].standings.entries (divisions/conferences).
  const out = [];
  const myAbbr = (team.espn_team_id || '').toLowerCase();
  const groups = data.children || [data];
  let order = 0;
  for (const group of groups) {
    const entries = group?.standings?.entries || [];
    const scope = (group.name || 'league').toLowerCase().includes('division') ? 'division'
                : (group.name || '').toLowerCase().includes('conference') ? 'conference' : 'division';
    for (const e of entries) {
      const t = e.team || {};
      const stats = {};
      for (const s of (e.stats || [])) stats[s.name || s.type] = s.value ?? s.displayValue;
      const isMine = (t.abbreviation || '').toLowerCase() === myAbbr || String(t.id) === team.espn_team_id;
      out.push({
        scope,
        rank: parseInt(stats.rank || stats.playoffSeed) || (order + 1),
        entity_name: t.displayName || t.name || 'Unknown',
        entity_abbr: t.abbreviation || null,
        is_mine: isMine ? 1 : 0,
        wins: intOrNull(stats.wins), losses: intOrNull(stats.losses), ties: intOrNull(stats.ties),
        points: numOrNull(stats.winPercent),
        detail: stats.gamesBehind != null ? `GB ${stats.gamesBehind}` : null,
        display_order: order++,
      });
    }
    // Only keep the group containing my team if there are many; otherwise keep first.
  }
  // Prefer the division/group that contains my team.
  const mineGroups = out.filter(r => r.is_mine);
  if (mineGroups.length) {
    // Keep only rows sharing scope+nearby order with my team's group — simpler: keep all, UI shows my division.
  }
  return out.slice(0, 30);
}

async function fetchF1Standings(team) {
  // Jolpica-F1 (the maintained Ergast successor): clean driver + constructor
  // standings with points and wins. Free, no key. We compute gap-to-leader
  // and stash it in `detail`. https://api.jolpi.ca/ergast/f1/current/...
  const out = [];
  const UA = { 'User-Agent': 'Canopy/1.0' };
  const mineRe = /mercedes|russell|antonelli/i;

  // Driver standings.
  try {
    const r = await fetch('https://api.jolpi.ca/ergast/f1/current/driverStandings.json', { headers: UA });
    if (r.ok) {
      const data = await r.json();
      const lists = data?.MRData?.StandingsTable?.StandingsLists || [];
      const rows = lists[0]?.DriverStandings || [];
      const leaderPts = rows.length ? parseFloat(rows[0].points) : 0;
      let order = 0;
      for (const e of rows) {
        const d = e.Driver || {};
        const name = `${d.givenName || ''} ${d.familyName || ''}`.trim() || 'Unknown';
        const team_name = (e.Constructors && e.Constructors[0] && e.Constructors[0].name) || '';
        const pts = parseFloat(e.points) || 0;
        const gap = Math.round((leaderPts - pts) * 10) / 10;
        out.push({
          scope: 'drivers',
          rank: parseInt(e.position) || (order + 1),
          entity_name: name,
          entity_abbr: (d.code || d.permanentNumber || '').toString() || null,
          is_mine: mineRe.test(name) || mineRe.test(team_name) ? 1 : 0,
          wins: parseInt(e.wins) || 0,
          losses: null, ties: null,
          points: pts,
          detail: order === 0 ? 'leader' : `-${gap} pts`,
          display_order: order++,
        });
      }
    }
  } catch { /* leave drivers empty on failure */ }

  // Constructor standings.
  try {
    const r = await fetch('https://api.jolpi.ca/ergast/f1/current/constructorStandings.json', { headers: UA });
    if (r.ok) {
      const data = await r.json();
      const lists = data?.MRData?.StandingsTable?.StandingsLists || [];
      const rows = lists[0]?.ConstructorStandings || [];
      const leaderPts = rows.length ? parseFloat(rows[0].points) : 0;
      let order = 100; // keep constructors after drivers in display_order
      for (const e of rows) {
        const c = e.Constructor || {};
        const name = c.name || 'Unknown';
        const pts = parseFloat(e.points) || 0;
        const gap = Math.round((leaderPts - pts) * 10) / 10;
        out.push({
          scope: 'constructors',
          rank: parseInt(e.position) || (order - 99),
          entity_name: name,
          entity_abbr: null,
          is_mine: mineRe.test(name) ? 1 : 0,
          wins: parseInt(e.wins) || 0,
          losses: null, ties: null,
          points: pts,
          detail: (order === 100) ? 'leader' : `-${gap} pts`,
          display_order: order++,
        });
      }
    }
  } catch { /* leave constructors empty on failure */ }

  return out.slice(0, 60);
}

// Last race result for the Mercedes drivers: grid -> finish, points, fastest lap.
async function fetchF1LastRace() {
  const UA = { 'User-Agent': 'Canopy/1.0' };
  try {
    const r = await fetch('https://api.jolpi.ca/ergast/f1/current/last/results.json', { headers: UA });
    if (!r.ok) return null;
    const data = await r.json();
    const race = data?.MRData?.RaceTable?.Races?.[0];
    if (!race) return null;
    const mineRe = /russell|antonelli/i;
    const results = (race.Results || []).map(res => {
      const d = res.Driver || {};
      const name = `${d.givenName || ''} ${d.familyName || ''}`.trim();
      return {
        name,
        code: d.code || null,
        position: parseInt(res.position) || null,
        grid: parseInt(res.grid) || null,
        points: parseFloat(res.points) || 0,
        status: res.status || null,
        fastest_lap: res.FastestLap?.rank === '1',
        is_mine: mineRe.test(name) ? 1 : 0,
      };
    });
    return {
      race_name: race.raceName || null,
      circuit: race.Circuit?.circuitName || null,
      date: race.date || null,
      round: race.round || null,
      winner: results[0]?.name || null,
      mine: results.filter(r => r.is_mine),
      all: results,
    };
  } catch { return null; }
}

// ───────── team news (C19) ─────────
async function fetchTeamNews(team, log) {
  const nowSec = () => Math.floor(Date.now() / 1000);
  // ESPN news endpoint per sport/league, optionally team-scoped.
  let url = `${BASE}/${team.sport}/${team.league}/news`;
  if (team.kind === 'team' && team.espn_team_id) {
    url += `?team=${encodeURIComponent(team.espn_team_id)}`;
  }
  const resp = await fetch(url, { headers: { 'User-Agent': 'Canopy/1.0' } });
  if (!resp.ok) throw new Error(`news ${resp.status}`);
  const data = await resp.json();
  const articles = data.articles || [];
  return articles.slice(0, 6).map(a => ({
    headline: a.headline || a.title || 'Untitled',
    description: a.description ? a.description.slice(0, 240) : null,
    published: a.published || null,
    link: (a.links?.web?.href) || null,
  })).filter(n => n.headline);
}

function intOrNull(v) { const n = parseInt(v); return Number.isFinite(n) ? n : null; }
function numOrNull(v) { const n = parseFloat(v); return Number.isFinite(n) ? n : null; }
