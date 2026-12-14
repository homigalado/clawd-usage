const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// The recent pace needs readings at least this far apart (percentages are whole numbers) and no older than the span.
const RECENT_MIN_MS = 10 * MINUTE;
const RECENT_SPAN_MS = HOUR;

const windowLength = (w) => (w.period === 'session' ? 5 * HOUR : 7 * 24 * HOUR);

/**
 * Where each usage window is heading. `proj` is the percentage the window ends at if the pace since it
 * opened holds; `eta` is when it reaches 100% at the pace of the last hour (or, without enough recent
 * readings, at the pace since it opened), given only when that comes before the window renews.
 */
export class Forecaster {
  constructor() {
    this.history = new Map(); // "account|period|model|label" -> [{ t, pct }], oldest first
  }

  observe(account, w, now) {
    if (w.resets == null || w.resets <= now) return {};
    const length = windowLength(w);
    const key = `${account}|${w.period}|${w.model}|${w.label}`;
    let h = this.history.get(key) ?? [];
    // A drop means the window renewed: older readings describe the previous one.
    if (h.length && w.pct < h[h.length - 1].pct) h = [];
    h.push({ t: now, pct: w.pct });
    h = h.filter((s) => s.t >= now - RECENT_SPAN_MS);
    this.history.set(key, h);
    if (w.pct >= 100) return {};

    const elapsed = now - (w.resets - length);
    const average = elapsed >= length * 0.05 && w.pct > 0 ? w.pct / elapsed : null; // percent per ms
    const oldest = h[0];
    const recent = now - oldest.t >= RECENT_MIN_MS ? (w.pct - oldest.pct) / (now - oldest.t) : null;
    const out = {};
    if (average) {
      const proj = Math.min(100, Math.round(w.pct + average * (w.resets - now)));
      if (proj > w.pct) out.proj = proj;
    }
    const pace = recent ?? average;
    if (pace > 0) {
      const eta = now + (100 - w.pct) / pace;
      if (eta < w.resets) out.eta = Math.round(eta);
    }
    return out;
  }
}
