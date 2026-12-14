import { open, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

/** Extracts the usage of one assistant API response from a Claude Code transcript line. */
export function parseRecord(line) {
  if (!line.includes('"usage"')) return null;
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  const m = o.message;
  if (o.type !== 'assistant' || !m?.usage || !m.id) return null;
  const u = m.usage;
  const ts = Date.parse(o.timestamp);
  if (Number.isNaN(ts)) return null;
  const write = u.cache_creation_input_tokens ?? 0;
  // Older logs lack the 5m/1h split; their writes were all 5-minute cache.
  const write1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  return {
    // One response is logged once per content block, each line repeating the same usage.
    key: `${m.id}:${o.requestId ?? ''}`,
    ts,
    model: m.model,
    session: o.sessionId ?? null,
    // Transcripts read through a link may come from Windows, so split on both separators.
    project: typeof o.cwd === 'string' ? o.cwd.split(/[\\/]/).filter(Boolean).pop() ?? null : null,
    usage: {
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite5m: write - write1h,
      cacheWrite1h: write1h,
    },
  };
}

const CHUNK = 8 * 1024 * 1024;

// Project folders are often symlinks (e.g. to another OS's Claude install), so links are followed;
// `visited` holds real paths, which stops link loops and reading one file through two paths.
async function* walkJsonl(dir, visited = new Set()) {
  let entries;
  try {
    const real = await realpath(dir);
    if (visited.has(real)) return;
    visited.add(real);
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    let isDir = e.isDirectory();
    let isFile = e.isFile();
    if (e.isSymbolicLink()) {
      try {
        const st = await stat(p);
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch {
        continue; // dangling link, e.g. an unmounted disk
      }
    }
    if (isDir) yield* walkJsonl(p, visited);
    else if (isFile && e.name.endsWith('.jsonl')) {
      const real = await realpath(p).catch(() => null);
      if (real && !visited.has(real)) {
        visited.add(real);
        yield real;
      }
    }
  }
}

/**
 * Reads the transcripts under `<configDir>/projects` incrementally: transcripts are append-only,
 * so each scan reads only the bytes added since the previous one.
 */
export class LogReader {
  constructor(configDir) {
    this.projectsDir = path.join(configDir, 'projects');
    this.files = new Map(); // path -> { offset, records }
  }

  /** Returns deduplicated usage records from files modified at or after `sinceMs`. */
  async scan(sinceMs) {
    const seenFiles = new Set();
    for await (const file of walkJsonl(this.projectsDir)) {
      let st;
      try {
        st = await stat(file);
      } catch {
        continue;
      }
      if (st.mtimeMs < sinceMs) continue;
      seenFiles.add(file);
      let state = this.files.get(file);
      if (!state || st.size < state.offset) {
        state = { offset: 0, records: [] };
        this.files.set(file, state);
      }
      if (st.size > state.offset) await this.#readTail(file, state, st.size);
    }
    for (const file of this.files.keys()) if (!seenFiles.has(file)) this.files.delete(file);

    const byKey = new Map();
    for (const { records } of this.files.values()) {
      for (const r of records) if (r.ts >= sinceMs) byKey.set(r.key, r);
    }
    return [...byKey.values()].sort((a, b) => a.ts - b.ts);
  }

  async #readTail(file, state, size) {
    const fh = await open(file, 'r');
    try {
      let carry = Buffer.alloc(0);
      while (state.offset + carry.length < size) {
        const pos = state.offset + carry.length;
        const chunk = Buffer.alloc(Math.min(CHUNK, size - pos));
        const { bytesRead } = await fh.read(chunk, 0, chunk.length, pos);
        if (bytesRead === 0) break;
        const buf = Buffer.concat([carry, chunk.subarray(0, bytesRead)]);
        // A line still being written has no trailing newline yet: leave it for the next scan.
        const end = buf.lastIndexOf(0x0a);
        if (end < 0) {
          carry = buf;
          continue;
        }
        for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
          const r = parseRecord(line);
          if (r) state.records.push(r);
        }
        state.offset += end + 1;
        carry = buf.subarray(end + 1);
      }
    } finally {
      await fh.close();
    }
  }
}
