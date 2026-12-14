import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MINUTE = 60_000;
// Notification types that leave Claude blocked until the person answers.
const WAITING_TYPES = new Set(['permission_prompt', 'elicitation_dialog', 'agent_needs_input']);
// A turn this long is worth calling the person back for when it ends.
export const DONE_ALERT_MIN_MS = MINUTE;
const DONE_ALERT_FOR_MS = 10 * MINUTE;
// Stop does not fire when a turn is interrupted: a "working" session whose transcript is this quiet is idle.
const WORKING_QUIET_MS = 15 * MINUTE;
// Sessions closed without SessionEnd (a crash, a killed terminal) are forgotten after this long.
const FORGET_MS = 12 * 3_600_000;
const MAX_LISTED = 5;
// The transcript can be flushed a little after the request was shown; only later growth means an answer.
const ANSWER_MARGIN_MS = 1_000;

const projectOf = (cwd) => (typeof cwd === 'string' ? cwd.split(/[\\/]/).filter(Boolean).pop() ?? null : null);
// "Claude needs your permission to use Bash" -> "Bash"
const toolOf = (message) => /\buse ([\w.:-]+)\s*$/.exec(message ?? '')?.[1] ?? null;

/**
 * The session record after one Claude Code hook event, or null when the session is over.
 * `prev` is the stored record (null for a session not seen before).
 */
export function applyHookEvent(prev, input, now) {
  const event = input.hook_event_name;
  if (event === 'SessionEnd') return null;
  const s = {
    id: input.session_id,
    project: projectOf(input.cwd) ?? prev?.project ?? null,
    transcript: input.transcript_path ?? prev?.transcript ?? null,
    state: prev?.state ?? 'idle',
    since: prev?.since ?? now,
    turnStart: prev?.turnStart ?? null,
    workedMs: prev?.workedMs ?? 0,
    tool: prev?.tool ?? null,
    doneAt: prev?.doneAt ?? null,
    lastTurnMs: prev?.lastTurnMs ?? null,
    updated: now,
  };
  const set = (state) => {
    if (s.state !== state) s.since = now;
    s.state = state;
  };
  switch (event) {
    case 'SessionStart':
      if (!prev) set('idle');
      break;
    case 'UserPromptSubmit':
      set('working');
      s.turnStart = now;
      s.tool = null;
      s.doneAt = null;
      break;
    case 'Notification':
      if (!WAITING_TYPES.has(input.notification_type)) return prev ? { ...prev, updated: now } : s;
      set('waiting');
      s.tool = toolOf(input.message);
      break;
    case 'Stop':
      if (s.turnStart != null) {
        s.lastTurnMs = now - s.turnStart;
        s.workedMs += s.lastTurnMs;
      }
      s.turnStart = null;
      s.tool = null;
      s.doneAt = now;
      set('idle');
      break;
    default:
      break;
  }
  return s;
}

const fileFor = (dir, id) => path.join(dir, `${String(id).replace(/[^\w.-]/g, '_')}.json`);

/** Records one hook event (the JSON Claude Code passes on stdin) in `dir`. */
export async function recordHookEvent(dir, input, now = Date.now()) {
  if (!input?.session_id || !input.hook_event_name) return;
  const file = fileFor(dir, input.session_id);
  let prev = null;
  try {
    prev = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    // first event of this session
  }
  const next = applyHookEvent(prev, input, now);
  if (!next) {
    await unlink(file).catch(() => {});
    return;
  }
  await mkdir(dir, { recursive: true });
  // Write then rename, so the daemon never reads a half-written record.
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(next));
  await rename(tmp, file);
}

/**
 * What the session records say now. The transcript settles what hooks cannot: a session that was
 * waiting has moved on once its transcript grew after the request (the person answered), and a
 * working one whose transcript went quiet was interrupted.
 */
export function sessionView(s, transcriptMtime, now) {
  let { state, since } = s;
  if (state === 'waiting' && transcriptMtime > s.since + ANSWER_MARGIN_MS) {
    state = 'working';
    since = s.turnStart ?? s.since;
  } else if (state === 'working' && Math.max(transcriptMtime ?? 0, s.updated) < now - WORKING_QUIET_MS) {
    state = 'idle';
    since = transcriptMtime ?? s.updated;
  }
  const worked = s.workedMs + (state === 'working' && s.turnStart != null ? now - s.turnStart : 0);
  return { ...s, state, since, worked };
}

const RANK = { waiting: 0, working: 1, idle: 2 };

/** Open sessions (waiting first, then working, then by most recent change) and the alert to show, if any. */
export function summarizeSessions(views, now) {
  const sorted = [...views].sort((a, b) => RANK[a.state] - RANK[b.state] || b.since - a.since);
  const waiting = sorted.find((s) => s.state === 'waiting');
  const done = sorted
    .filter((s) => s.state === 'idle' && s.doneAt && s.lastTurnMs >= DONE_ALERT_MIN_MS && now - s.doneAt < DONE_ALERT_FOR_MS)
    .sort((a, b) => b.doneAt - a.doneAt)[0];
  let alert = null;
  if (waiting) alert = { kind: 'waiting', project: waiting.project, tool: waiting.tool, at: waiting.since };
  else if (done) alert = { kind: 'done', project: done.project, took: done.lastTurnMs, at: done.doneAt };
  return { open: sorted.length, list: sorted.slice(0, MAX_LISTED), alert };
}

/** Reads the session records in `dir`, deleting those of sessions that ended without saying so. */
export async function readSessions(dir, now = Date.now()) {
  let names;
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json'));
  } catch {
    return summarizeSessions([], now);
  }
  const views = [];
  for (const name of names) {
    const file = path.join(dir, name);
    let s;
    try {
      s = JSON.parse(await readFile(file, 'utf8'));
    } catch {
      continue;
    }
    const mtime = s.transcript ? await stat(s.transcript).then((st) => st.mtimeMs, () => null) : null;
    if (Math.max(mtime ?? 0, s.updated) < now - FORGET_MS) {
      await unlink(file).catch(() => {});
      continue;
    }
    views.push(sessionView(s, mtime, now));
  }
  return summarizeSessions(views, now);
}
