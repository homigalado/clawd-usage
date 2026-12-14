import { costOf, savedOf } from './pricing.js';

const MINUTE = 60_000;
const HOUR = 3_600_000;
export const BLOCK_MS = 5 * HOUR;
// Requests further apart than this count as a break, not as time spent working.
const WORK_GAP_MS = 5 * MINUTE;
const BUSY_MS = 2 * MINUTE;
const TOP = 3;

function tokensOf(u) {
  return u.input + u.output + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
}

const cents = (usd) => Math.round(usd * 100) / 100;

function total(records) {
  let tokens = 0;
  let cost = 0;
  let unpriced = 0;
  for (const r of records) {
    tokens += tokensOf(r.usage);
    const c = costOf(r.model, r.usage);
    if (c === null) unpriced++;
    else cost += c;
  }
  return { tokens, cost: cents(cost), unpriced };
}

/** "claude-opus-5-5" -> "Opus"; null for ids that are not Claude models. */
export function modelFamily(model) {
  const m = /^claude-([a-z]+)/.exec(model ?? '');
  return m ? m[1][0].toUpperCase() + m[1].slice(1) : null;
}

// The `TOP` largest costs by `keyOf`, biggest first; with more groups than that, the last entry sums the rest.
function topCosts(records, keyOf, othersName) {
  const sums = new Map();
  for (const r of records) {
    const key = keyOf(r);
    const c = costOf(r.model, r.usage);
    if (key && c) sums.set(key, (sums.get(key) ?? 0) + c);
  }
  const sorted = [...sums].sort((a, b) => b[1] - a[1]);
  if (othersName && sorted.length > TOP) {
    const rest = sorted.splice(TOP - 1).reduce((sum, [, c]) => sum + c, 0);
    sorted.push([othersName, rest]);
  }
  return sorted.slice(0, TOP).map(([name, cost]) => ({ name, cost: cents(cost) }));
}

// Wall-clock time Claude was working on this PC: gaps between consecutive requests of any session that are
// not breaks. Parallel sessions overlap, so summing per session would count the same hour more than once.
function workedMs(records) {
  let worked = 0;
  for (let i = 1; i < records.length; i++) {
    const gap = records[i].ts - records[i - 1].ts;
    if (gap <= WORK_GAP_MS) worked += gap;
  }
  return worked;
}

/**
 * The usage window Claude's 5-hour limit runs on, approximated from local logs: it opens at the hour
 * of the first request after the previous window closed and lasts five hours. Returns the window
 * containing `now`, or null when no request has opened one.
 */
export function activeBlock(records, now) {
  let start = null;
  for (const r of records) {
    if (start === null || r.ts >= start + BLOCK_MS) start = Math.floor(r.ts / HOUR) * HOUR;
  }
  if (start === null || now >= start + BLOCK_MS) return null;
  return { start, end: start + BLOCK_MS };
}

/**
 * Totals for the active 5-hour window, the local calendar day and the last 7 days, plus what the
 * API-usage pages show: spend over the last hour, the month at the last week's pace, cache savings,
 * one total per local day, today's split by model and by project, and today's sessions. `records` sorted by ts.
 */
export function summarize(records, now = Date.now()) {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const weekStart = now - 7 * 24 * HOUR;
  const block = activeBlock(records, now);
  const todays = records.filter((r) => r.ts >= dayStart.getTime());
  const week = total(records.filter((r) => r.ts >= weekStart));

  // Calendar days, not 24-hour steps, so a daylight-saving change does not shift a bar into the wrong day.
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const from = new Date(dayStart);
    from.setDate(from.getDate() - i);
    const to = new Date(from);
    to.setDate(to.getDate() + 1);
    days.push(total(records.filter((r) => r.ts >= from.getTime() && r.ts < to.getTime())).cost);
  }
  const daysInMonth = new Date(dayStart.getFullYear(), dayStart.getMonth() + 1, 0).getDate();

  return {
    block: block && { ...total(records.filter((r) => r.ts >= block.start)), ends: block.end },
    today: total(todays),
    week,
    rate: total(records.filter((r) => r.ts > now - HOUR)).cost,
    month: cents((week.cost / 7) * daysInMonth),
    saved: cents(todays.reduce((sum, r) => sum + savedOf(r.model, r.usage), 0)),
    days,
    models: topCosts(todays, (r) => modelFamily(r.model), 'Outros'),
    projects: topCosts(todays, (r) => r.project, null),
    sessions: new Set(todays.map((r) => r.session).filter(Boolean)).size,
    workedSec: Math.round(workedMs(todays) / 1000),
    busy: records.length > 0 && records[records.length - 1].ts > now - BUSY_MS,
  };
}
