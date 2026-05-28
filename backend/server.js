/**
 * Canopy — main server entry point.
 */

import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getDb } from './db.js';
import { startScheduler, runFetcher } from './fetchers/index.js';

import './fetchers/weather.js';
import './fetchers/market.js';
import './fetchers/news.js';
import './fetchers/sports.js';
import './fetchers/jobs.js';
import './fetchers/gas.js';

import statusRouter from './routes/status.js';
import dataRouter from './routes/data.js';
import briefingRouter from './routes/briefing.js';
import dashboardRouter from './routes/dashboard.js';
import sportsRouter from './routes/sports.js';
import financeRouter from './routes/finance.js';
import tasksRouter from './routes/tasks.js';
import exportRouter from './routes/export.js';
import habitsRouter from './routes/habits.js';
import adminRouter from './routes/admin.js';
import settingsRouter from './routes/settings.js';
import discoverRouter from './routes/discover.js';
import insightsRouter from './routes/insights.js';
import hueRouter from './routes/hue.js';
import questsRouter from './routes/quests.js';
import weatherSafetyRouter from './routes/weather-safety.js';
import recipesRouter from './routes/recipes.js';
import solariRouter from './routes/solari.js';
import f1raceRouter from './routes/f1race.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');

const app = express();
app.use(express.json());

app.use('/api/status', statusRouter);
app.use('/api/data', dataRouter);
app.use('/api/briefing', briefingRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/sports', sportsRouter);
app.use('/api/finance', financeRouter);
app.use('/api/tasks', tasksRouter);
app.use('/api/export', exportRouter);
app.use('/api/habits', habitsRouter);
app.use('/api/admin', adminRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/discover', discoverRouter);
app.use('/api/insights', insightsRouter);
app.use('/api/hue', hueRouter);
app.use('/api/quests', questsRouter);
app.use('/api/weather-safety', weatherSafetyRouter);
app.use('/api/recipes', recipesRouter);
app.use('/api/solari', solariRouter);
app.use('/api/f1race', f1raceRouter);

app.get('/api/run/:fetcher', async (req, res) => {
  try {
    await runFetcher(req.params.fetcher);
    res.json({ ok: true, fetcher: req.params.fetcher });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.use(express.static(FRONTEND_DIR));

app.get(/^(?!\/api\/).*/, (req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

const PORT = parseInt(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

getDb();

app.listen(PORT, HOST, () => {
  console.log(`╭─────────────────────────────────────────╮`);
  console.log(`│  Canopy is alive                        │`);
  console.log(`│  http://${HOST}:${PORT}                       │`);
  console.log(`│  Phase C21 — quest system online                 │`);
  console.log(`╰─────────────────────────────────────────╯`);
  startScheduler();
});

const shutdown = (signal) => {
  console.log(`\n${signal} received — shutting down.`);
  process.exit(0);
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
