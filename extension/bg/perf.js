// Cheap counters for diagnosing slowness (exposed via api.getPerfStats).
export const perf = { since: Date.now(), counters: {} };

export function track(name, ms = 0, bytes = 0) {
  const c = perf.counters[name] || (perf.counters[name] = { count: 0, totalMs: 0, maxMs: 0, bytes: 0 });
  c.count++;
  c.totalMs += ms;
  if (ms > c.maxMs) c.maxMs = ms;
  c.bytes += bytes;
}

export function snapshot() {
  const out = {};
  for (const [k, c] of Object.entries(perf.counters)) {
    out[k] = { ...c, totalMs: Math.round(c.totalMs), maxMs: Math.round(c.maxMs), avgMs: c.count ? +(c.totalMs / c.count).toFixed(2) : 0 };
  }
  return { sinceMs: Date.now() - perf.since, counters: out };
}

export function resetPerf() { perf.since = Date.now(); perf.counters = {}; }
