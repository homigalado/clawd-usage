// USD per million tokens at first-party API list price (2026-11). Subscription usage has no per-token
// bill, so for Claude Code logs this is an "API-equivalent" estimate, not money actually spent.
const PRICES = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-mythos-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-fable-5-1': { input: 10, output: 50 },
  'claude-mythos-5-1': { input: 10, output: 50 },
  'claude-fable-5': { input: 10, output: 50 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-opus-4-7': { input: 5, output: 25 },
  'claude-opus-4-6': { input: 5, output: 25 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-haiku-4-5': { input: 1, output: 5 },
};

// Logged model ids may carry a date suffix (claude-haiku-4-5-20251001); match the longest known prefix.
const KNOWN = Object.keys(PRICES).sort((a, b) => b.length - a.length);

export function priceFor(model) {
  if (!model) return null;
  const key = KNOWN.find((k) => model === k || model.startsWith(`${k}-`));
  return key ? PRICES[key] : null;
}

/** Estimated USD for one usage record, or null when the model's price is unknown. */
export function costOf(model, u) {
  const p = priceFor(model);
  if (!p) return null;
  const cacheRead = p.cacheRead ?? p.input * 0.1;
  const write5m = u.cacheWrite5m * p.input * 1.25;
  const write1h = u.cacheWrite1h * p.input * 2;
  return (u.input * p.input + u.output * p.output + u.cacheRead * cacheRead + write5m + write1h) / 1e6;
}

/** USD the prompt cache saved on one record: the same tokens at the plain input price, minus what reads and writes cost. */
export function savedOf(model, u) {
  const p = priceFor(model);
  if (!p) return 0;
  const cacheRead = p.cacheRead ?? p.input * 0.1;
  return (u.cacheRead * (p.input - cacheRead) - u.cacheWrite5m * p.input * 0.25 - u.cacheWrite1h * p.input) / 1e6;
}
