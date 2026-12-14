const sec = (ms) => (ms == null ? null : Math.floor(ms / 1000));
const tc = ({ tokens, cost }) => ({ tokens, cost });
const LATIN1 = /[\x20-\x7e\xa0-\xff]/;
// The device fonts cover Latin-1: keep those characters, fold the rest to their base letter or drop them.
export const deviceText = (s) =>
  s == null
    ? s
    : [...String(s).normalize('NFC')]
        .map((c) => (LATIN1.test(c) ? c : [...c.normalize('NFD')].filter((d) => LATIN1.test(d)).join('')))
        .join('');

const session = (s) => ({ name: deviceText(s.project ?? '?'), state: s.state, tool: deviceText(s.tool), since: sec(s.since), worked: sec(s.worked) });

/** The line sent to the device: newline-terminated JSON, times in Unix seconds. */
export function buildFrame({ accounts, local, sessions = null, status = null }, now = Date.now()) {
  const sum = local?.summary;
  const alert = sessions?.alert;
  return {
    v: 2,
    ts: sec(now),
    tz: -new Date(now).getTimezoneOffset(), // minutes east of UTC
    accounts: accounts.map((a) => ({
      name: deviceText(a.name),
      plan: deviceText(a.plan),
      status: a.status,
      active: a.active || undefined,
      switchable: a.switchable || undefined,
      windows: a.windows.map((w) => ({
        period: w.period,
        model: deviceText(w.model),
        label: deviceText(w.label),
        pct: w.pct,
        resets: sec(w.resets),
        active: w.active,
        eta: sec(w.eta),
        proj: w.proj,
      })),
    })),
    local: local && {
      name: deviceText(local.name),
      block: sum.block && { ...tc(sum.block), ends: sec(sum.block.ends) },
      today: tc(sum.today),
      week: tc(sum.week),
      rate: sum.rate,
      month: sum.month,
      saved: sum.saved,
      days: sum.days,
      models: sum.models.map((m) => ({ name: deviceText(m.name), cost: m.cost })),
      projects: sum.projects.map((p) => ({ name: deviceText(p.name), cost: p.cost })),
      sessions: sum.sessions,
      worked: sum.workedSec,
    },
    busy: !!(sum?.busy || sessions?.list.some((s) => s.state === 'working')),
    sessions: sessions && {
      open: sessions.open,
      list: sessions.list.map(session),
      alert: alert && { kind: alert.kind, name: deviceText(alert.project ?? '?'), tool: deviceText(alert.tool), took: sec(alert.took), at: sec(alert.at) },
    },
    status: status && { since: sec(status.since) },
  };
}
