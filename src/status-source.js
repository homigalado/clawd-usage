// Public Statuspage summary of Claude's services; no login involved.
const STATUS_URL = 'https://status.claude.com/api/v2/summary.json';
const POLL_MS = 5 * 60_000;
// The services a Claude Code user depends on.
const WATCHED = /^(claude\.ai|Claude Code|Claude API\b)/;

/** `{ since }` (Unix ms) when a watched service is not operational, else null. */
export function parseStatus(body, now) {
  const down = (body?.components ?? []).filter((c) => WATCHED.test(c.name ?? '') && c.status && c.status !== 'operational');
  if (!down.length) return null;
  const starts = (body.incidents ?? [])
    .filter((i) => i.status !== 'resolved' && i.status !== 'postmortem')
    .map((i) => Date.parse(i.started_at ?? i.created_at))
    .filter((t) => !Number.isNaN(t));
  return { since: starts.length ? Math.min(...starts) : now };
}

export class StatusSource {
  constructor(fetchFn = fetch) {
    this.fetch = fetchFn;
    this.last = null;
    this.nextPoll = 0;
  }

  async read(now = Date.now()) {
    if (now < this.nextPoll) return this.last;
    this.nextPoll = now + POLL_MS;
    try {
      const res = await this.fetch(STATUS_URL, { headers: { 'User-Agent': 'clawd-usage' }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const next = parseStatus(await res.json(), now);
      // Keep the first moment it was seen down when the page gives no incident start.
      this.last = next && this.last ? { since: Math.min(this.last.since, next.since) } : next;
    } catch {
      // A status page that cannot be reached says nothing about Claude: keep the last answer.
    }
    return this.last;
  }
}
