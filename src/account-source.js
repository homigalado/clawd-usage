import { readFile } from 'node:fs/promises';
import { VERSION } from './version.js';

// Undocumented endpoint Claude Code itself uses for /usage; its shape may change without notice.
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const MIN_POLL_MS = 60_000;
// The endpoint rate-limits hard (and other tools may poll the same account), so back off on 429.
const BACKOFF_START_MS = 120_000;
const BACKOFF_MAX_MS = 600_000;

const PLAN_NAMES = { pro: 'Pro', max: 'Max', team: 'Team', enterprise: 'Enterprise', ultra: 'Ultra', free: 'Free' };

/** Display name of the subscription, e.g. ("max", "default_claude_max_20x") -> "Max 20x". */
export function planName(subscriptionType, rateLimitTier) {
  if (!subscriptionType) return null;
  const base = PLAN_NAMES[subscriptionType] ?? subscriptionType[0].toUpperCase() + subscriptionType.slice(1);
  const mult = /(\d+)x\b/.exec(rateLimitTier ?? '');
  return mult ? `${base} ${mult[1]}x` : base;
}

export async function readCredentials(file) {
  const oauth = JSON.parse(await readFile(file, 'utf8')).claudeAiOauth;
  if (!oauth?.accessToken) throw new Error('no Claude login in this file');
  return {
    token: oauth.accessToken,
    expiresAt: oauth.expiresAt ?? null,
    plan: planName(oauth.subscriptionType, oauth.rateLimitTier),
  };
}

const titleCase = (s) => s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

function resetsMs(iso) {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? null : t;
}

function limitKind(limit) {
  const model = limit.scope?.model?.display_name ?? null;
  const kind = `${limit.kind ?? ''} ${limit.group ?? ''}`.toLowerCase();
  const period = /session|five|5h|hour/.test(kind) ? 'session' : /week|seven|7d/.test(kind) || model ? 'week' : null;
  return { period, model, label: period || !limit.kind ? null : titleCase(limit.kind) };
}

function legacyKind(key) {
  if (key === 'five_hour') return { period: 'session', model: null, label: null };
  if (key === 'seven_day') return { period: 'week', model: null, label: null };
  const scoped = /^seven_day_(opus|sonnet|fable|haiku|mythos)$/.exec(key);
  return scoped ? { period: 'week', model: titleCase(scoped[1]), label: null } : null;
}

/**
 * Usage windows from the usage response. Current responses list them in `limits` (`percent`,
 * `resets_at`, an optional model `scope`, `is_active` on the one holding the account back); older
 * ones only had `five_hour`, `seven_day` and `seven_day_<model>` objects with `utilization`.
 * Each window has a `period` ('session', 'week' or null), the `model` it is limited to and, without a
 * period, the service's own `label`: the device names them in its own language.
 */
export function parseUsage(body) {
  let windows;
  if (Array.isArray(body?.limits) && body.limits.length) {
    windows = body.limits
      .filter((l) => typeof l?.percent === 'number')
      .map((l) => ({ ...limitKind(l), pct: Math.round(l.percent), resets: resetsMs(l.resets_at), active: !!l.is_active }));
  } else {
    windows = Object.entries(body ?? {})
      .map(([key, v]) => {
        const kind = legacyKind(key);
        if (!kind || typeof v?.utilization !== 'number') return null;
        return { ...kind, pct: Math.round(v.utilization), resets: resetsMs(v.resets_at), active: false };
      })
      .filter(Boolean);
  }
  const rank = (w) => (w.period === 'session' ? 0 : w.period === 'week' && !w.model ? 1 : 2);
  return windows.sort((a, b) => rank(a) - rank(b));
}

/**
 * One subscription account: its plan and usage windows. Reads the login Claude Code keeps on disk and
 * never refreshes it (refreshing would invalidate Claude Code's own copy), so an expired login is
 * reported as such until Claude Code renews it.
 */
export class AccountSource {
  constructor({ name, credentials }, fetchFn = fetch) {
    this.name = name;
    this.file = credentials;
    this.fetch = fetchFn;
    this.last = null;
    this.nextPoll = 0;
    this.backoff = 0;
  }

  async read(now = Date.now()) {
    if (this.last && now < this.nextPoll) return this.last;
    this.nextPoll = now + MIN_POLL_MS;
    let creds;
    try {
      creds = await readCredentials(this.file);
    } catch (err) {
      return (this.last = { name: this.name, plan: null, status: 'no-login', windows: [], error: err.message });
    }
    const base = { name: this.name, plan: creds.plan };
    if (creds.expiresAt && creds.expiresAt <= now) {
      return (this.last = { ...base, status: 'expired', windows: this.last?.windows ?? [] });
    }
    try {
      const res = await this.fetch(USAGE_URL, {
        headers: {
          Authorization: `Bearer ${creds.token}`,
          'anthropic-beta': 'oauth-2025-04-20',
          'User-Agent': `clawd-usage/${VERSION}`,
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 401) return (this.last = { ...base, status: 'expired', windows: [] });
      if (res.status === 429) {
        this.backoff = this.backoff ? Math.min(this.backoff * 2, BACKOFF_MAX_MS) : BACKOFF_START_MS;
        this.nextPoll = now + this.backoff;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.backoff = 0;
      return (this.last = { ...base, status: 'ok', windows: parseUsage(await res.json()), updated: now });
    } catch (err) {
      // Keep showing the last known windows through transient failures (rate limits, network).
      return (this.last = { ...base, status: 'error', windows: this.last?.windows ?? [], error: err.message });
    }
  }
}
