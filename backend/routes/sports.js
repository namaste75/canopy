/**
 * /api/sports — assembles sports data for the briefing panel and dashboard.
 *
 * For each followed team, returns the latest result and next upcoming game.
 * Teams are grouped by priority so the UI can lead with the Vikings & F1.
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();

function teamPayload(db, team) {
  const games = db.prepare(`
    SELECT * FROM sports_games WHERE team_id = ? ORDER BY start_ts DESC
  `).all(team.id);

  const now = Math.floor(Date.now() / 1000);
  const lastResult = games.find(g => g.state === 'post');
  const live = games.find(g => g.state === 'in');
  // Next upcoming = earliest future pre-game.
  const upcoming = games
    .filter(g => g.state === 'pre' && (g.start_ts || 0) >= now - 14400)
    .sort((a, b) => (a.start_ts || 0) - (b.start_ts || 0))[0];

  return {
    id: team.id,
    sport: team.sport,
    league: team.league,
    display_name: team.display_name,
    short_name: team.short_name,
    priority: team.priority,
    kind: team.kind,
    last_result: lastResult ? slimGame(lastResult) : null,
    live: live ? slimGame(live) : null,
    next_game: upcoming ? slimGame(upcoming) : null,
  };
}

function slimGame(g) {
  return {
    state: g.state,
    start_ts: g.start_ts,
    status_detail: g.status_detail,
    home_name: g.home_name, home_abbr: g.home_abbr, home_score: g.home_score, home_is_mine: !!g.home_is_mine,
    away_name: g.away_name, away_abbr: g.away_abbr, away_score: g.away_score, away_is_mine: !!g.away_is_mine,
    event_name: g.event_name,
    event_summary: g.event_summary,
    result_for_me: g.result_for_me,
  };
}

router.get('/', (req, res) => {
  const db = getDb();
  const teams = db.prepare(`SELECT * FROM sports_teams WHERE active=1 ORDER BY display_order`).all();
  const payload = teams.map(t => teamPayload(db, t));

  // Last fetch metadata so the UI can show freshness.
  const lastRun = db.prepare(`
    SELECT finished_at, status FROM fetcher_runs
     WHERE fetcher='sports' AND status='success'
     ORDER BY finished_at DESC LIMIT 1
  `).get();

  res.json({
    generated_at: Math.floor(Date.now() / 1000),
    last_fetch: lastRun?.finished_at ?? null,
    teams: payload,
  });
});

// Detail for one team: standings + recent games + news.
router.get('/:id/detail', (req, res) => {
  const db = getDb();
  const team = db.prepare('SELECT * FROM sports_teams WHERE id=?').get(req.params.id);
  if (!team) return res.status(404).json({ ok: false, error: 'team not found' });

  const recent = db.prepare(`
    SELECT * FROM sports_games WHERE team_id=? AND state='post'
     ORDER BY start_ts DESC LIMIT 5
  `).all(team.id).map(slimGame);

  const upcoming = db.prepare(`
    SELECT * FROM sports_games WHERE team_id=? AND state='pre' AND start_ts >= ?
     ORDER BY start_ts ASC LIMIT 5
  `).all(team.id, Math.floor(Date.now()/1000) - 14400).map(slimGame);

  const standings = db.prepare(`
    SELECT scope, rank, entity_name, entity_abbr, is_mine, wins, losses, ties, points, detail
      FROM sports_standings WHERE team_id=? ORDER BY display_order
  `).all(team.id);

  const news = db.prepare(`
    SELECT headline, description, published, link FROM sports_news
     WHERE team_id=? ORDER BY fetched_at DESC, id DESC LIMIT 6
  `).all(team.id);

  // F1 last-race result (drivers' finish), if present.
  let f1_last_race = null;
  if (team.kind === 'constructor' || team.league === 'f1') {
    const row = db.prepare('SELECT value FROM settings WHERE key=?').get(`f1_last_race_${team.id}`);
    if (row) { try { f1_last_race = JSON.parse(row.value); } catch {} }
  }

  res.json({
    team: {
      id: team.id, display_name: team.display_name, short_name: team.short_name,
      sport: team.sport, league: team.league, kind: team.kind, priority: team.priority,
    },
    recent, upcoming, standings, news, f1_last_race,
  });
});

export default router;
