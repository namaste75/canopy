/**
 * /api/export/xlsx — generate a combined Excel workbook of Canopy data.
 *
 * Builds one .xlsx with multiple tabs (Tasks, Goals, Bills, Portfolio, and
 * later Habits / Habit History) and streams it as a download. Generated
 * fresh on each request so it always reflects current state.
 *
 * Uses exceljs (pure JS, no native deps) so it runs anywhere Node runs.
 */

import { Router } from 'express';
import ExcelJS from 'exceljs';
import { getDb } from '../db.js';

const router = Router();

// Shared styling helpers.
const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E5430' } };
const HEADER_FONT = { bold: true, color: { argb: 'FFFFFFFF' }, name: 'Arial', size: 11 };
const BODY_FONT = { name: 'Arial', size: 10 };

function tsToDate(sec) {
  return sec ? new Date(sec * 1000) : null;
}

function styleHeader(row) {
  row.eachCell(cell => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle' };
  });
  row.height = 20;
}

function autoWidth(sheet, widths) {
  widths.forEach((w, i) => { sheet.getColumn(i + 1).width = w; });
}

router.get('/xlsx', async (req, res) => {
  const db = getDb();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Canopy';
  wb.created = new Date();

  // ── Tasks ──
  const tasks = db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all();
  const taskSheet = wb.addWorksheet('Tasks');
  taskSheet.addRow(['Title', 'Status', 'Priority', 'Project', 'Due Date', 'Created', 'Completed', 'Source', 'Notes']);
  styleHeader(taskSheet.getRow(1));
  for (const t of tasks) {
    const row = taskSheet.addRow([
      t.title, t.status, t.priority, t.project || '',
      tsToDate(t.due_date), tsToDate(t.created_at), tsToDate(t.completed_at),
      t.source, t.notes || '',
    ]);
    row.eachCell(c => { c.font = BODY_FONT; });
  }
  ['E', 'F', 'G'].forEach(col => {
    taskSheet.getColumn(col).numFmt = 'yyyy-mm-dd';
  });
  autoWidth(taskSheet, [40, 10, 9, 12, 14, 14, 14, 9, 30]);

  // ── Goals ──
  const goals = db.prepare('SELECT * FROM goals WHERE active=1 ORDER BY display_order').all();
  const goalSheet = wb.addWorksheet('Goals');
  goalSheet.addRow(['Goal', 'Current', 'Target', 'Progress %', 'Updated']);
  styleHeader(goalSheet.getRow(1));
  goals.forEach((g, i) => {
    const r = goalSheet.addRow([g.name, g.current_amount, g.target_amount, null, tsToDate(g.updated_at)]);
    // Progress as a real formula so it stays dynamic if edited in Excel.
    const rowNum = i + 2;
    goalSheet.getCell(`D${rowNum}`).value = { formula: `IF(C${rowNum}=0,0,B${rowNum}/C${rowNum})` };
    r.eachCell(c => { c.font = BODY_FONT; });
  });
  goalSheet.getColumn('B').numFmt = '$#,##0';
  goalSheet.getColumn('C').numFmt = '$#,##0';
  goalSheet.getColumn('D').numFmt = '0.0%';
  goalSheet.getColumn('E').numFmt = 'yyyy-mm-dd';
  autoWidth(goalSheet, [26, 14, 14, 12, 14]);

  // ── Bills ──
  const bills = db.prepare('SELECT * FROM bills WHERE active=1 ORDER BY due_day').all();
  const billSheet = wb.addWorksheet('Bills');
  billSheet.addRow(['Bill', 'Amount', 'Due Day', 'Category', 'Notes']);
  styleHeader(billSheet.getRow(1));
  for (const b of bills) {
    const r = billSheet.addRow([b.name, b.amount, b.due_day || '', b.category || '', b.notes || '']);
    r.eachCell(c => { c.font = BODY_FONT; });
  }
  billSheet.getColumn('B').numFmt = '$#,##0';
  // Monthly total as a formula.
  const billTotalRow = billSheet.addRow(['Monthly Total', null, '', '', '']);
  billSheet.getCell(`B${billTotalRow.number}`).value = { formula: `SUM(B2:B${bills.length + 1})` };
  billSheet.getCell(`B${billTotalRow.number}`).numFmt = '$#,##0';
  billSheet.getRow(billTotalRow.number).font = { bold: true, name: 'Arial', size: 10 };
  autoWidth(billSheet, [24, 12, 9, 14, 26]);

  // ── Habits (current state + stats) ──
  const habits = db.prepare('SELECT * FROM habits WHERE active=1 ORDER BY display_order').all();
  const habitSheet = wb.addWorksheet('Habits');
  habitSheet.addRow(['Habit', 'Type', 'Target', 'Unit', 'Cadence', '30-Day Met', '30-Day %']);
  styleHeader(habitSheet.getRow(1));
  const cutoff30 = (() => {
    const d = new Date(Date.now() - 30 * 86400000);
    return d.toISOString().slice(0, 10);
  })();
  for (const h of habits) {
    const logs = db.prepare('SELECT value FROM habit_logs WHERE habit_id=? AND log_date >= ?').all(h.id, cutoff30);
    const met = logs.filter(l => h.type === 'count' ? l.value >= (h.target || 1) : l.value >= 1).length;
    const r = habitSheet.addRow([
      h.name, h.type, h.target ?? '', h.unit || '', h.cadence,
      met, met / 30,
    ]);
    r.eachCell(c => { c.font = BODY_FONT; });
  }
  habitSheet.getColumn('G').numFmt = '0.0%';
  autoWidth(habitSheet, [26, 9, 9, 12, 10, 12, 11]);

  // ── Habit History (one row per habit per logged day) ──
  const logs = db.prepare(`
    SELECT h.name AS habit, hl.log_date, hl.value, h.type, h.target, hl.source
      FROM habit_logs hl
      JOIN habits h ON h.id = hl.habit_id
     ORDER BY hl.log_date DESC, h.display_order
  `).all();
  const histSheet = wb.addWorksheet('Habit History');
  histSheet.addRow(['Date', 'Habit', 'Value', 'Met', 'Source']);
  styleHeader(histSheet.getRow(1));
  for (const l of logs) {
    const met = l.type === 'count' ? l.value >= (l.target || 1) : l.value >= 1;
    const r = histSheet.addRow([l.log_date, l.habit, l.value, met ? 'Yes' : 'No', l.source]);
    r.eachCell(c => { c.font = BODY_FONT; });
  }
  autoWidth(histSheet, [14, 26, 10, 8, 10]);

  // ── Portfolio ──
  const positions = db.prepare(`
    SELECT p.symbol, p.shares, p.avg_cost, q.price, q.name, s.sector
      FROM portfolio_positions p
      LEFT JOIN market_quotes q ON q.symbol = p.symbol
      LEFT JOIN position_sectors s ON s.symbol = p.symbol
     ORDER BY p.symbol
  `).all();
  const portSheet = wb.addWorksheet('Portfolio');
  portSheet.addRow(['Symbol', 'Name', 'Sector', 'Shares', 'Avg Cost', 'Price', 'Value', 'Cost Basis', 'P&L', 'P&L %']);
  styleHeader(portSheet.getRow(1));
  positions.forEach((p, i) => {
    const rowNum = i + 2;
    const r = portSheet.addRow([
      p.symbol, p.name || '', p.sector || 'Other', p.shares, p.avg_cost, p.price ?? null,
      null, null, null, null,
    ]);
    // Value, cost, P&L, P&L% as formulas.
    portSheet.getCell(`G${rowNum}`).value = { formula: `IF(F${rowNum}="","",D${rowNum}*F${rowNum})` };
    portSheet.getCell(`H${rowNum}`).value = { formula: `D${rowNum}*E${rowNum}` };
    portSheet.getCell(`I${rowNum}`).value = { formula: `IF(G${rowNum}="","",G${rowNum}-H${rowNum})` };
    portSheet.getCell(`J${rowNum}`).value = { formula: `IF(OR(G${rowNum}="",H${rowNum}=0),"",(G${rowNum}-H${rowNum})/H${rowNum})` };
    r.eachCell(c => { c.font = BODY_FONT; });
  });
  const ptot = positions.length + 2;
  const totalRow = portSheet.addRow(['TOTAL', '', '', '', '', '', null, null, null, null]);
  portSheet.getCell(`G${ptot}`).value = { formula: `SUM(G2:G${positions.length + 1})` };
  portSheet.getCell(`H${ptot}`).value = { formula: `SUM(H2:H${positions.length + 1})` };
  portSheet.getCell(`I${ptot}`).value = { formula: `G${ptot}-H${ptot}` };
  portSheet.getCell(`J${ptot}`).value = { formula: `IF(H${ptot}=0,"",(G${ptot}-H${ptot})/H${ptot})` };
  portSheet.getRow(ptot).font = { bold: true, name: 'Arial', size: 10 };
  ['E', 'F', 'G', 'H', 'I'].forEach(c => { portSheet.getColumn(c).numFmt = '$#,##0.00'; });
  portSheet.getColumn('J').numFmt = '0.0%';
  autoWidth(portSheet, [9, 24, 16, 9, 11, 11, 13, 13, 13, 9]);

  // ── Summary cover sheet (first tab) ──
  const summary = wb.addWorksheet('Summary', { properties: { tabColor: { argb: 'FF42B462' } } });
  wb.worksheets.pop(); // remove from end
  wb.worksheets.unshift(summary); // move to front
  summary.addRow(['Canopy Export']);
  summary.getCell('A1').font = { bold: true, size: 16, name: 'Arial', color: { argb: 'FF1E5430' } };
  summary.addRow(['Generated', new Date()]);
  summary.getCell('B2').numFmt = 'yyyy-mm-dd hh:mm';
  summary.addRow([]);
  summary.addRow(['Tab', 'Rows']);
  styleHeader(summary.getRow(4));
  summary.addRow(['Tasks', tasks.length]);
  summary.addRow(['Goals', goals.length]);
  summary.addRow(['Bills', bills.length]);
  summary.addRow(['Habits', habits.length]);
  summary.addRow(['Habit History', logs.length]);
  summary.addRow(['Portfolio', positions.length]);
  autoWidth(summary, [22, 22]);

  // Stream.
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="canopy-export-${stamp}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

export default router;
