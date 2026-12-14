import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export function stateDir() {
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? os.homedir(), 'clawd-usage');
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'clawd-usage');
}

function expandHome(p) {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
}

const clauthProfiles = () => expandHome('~/.clauth/profiles');

// The clauth profile that owns a credentials file, if one does.
function clauthProfile(credentials) {
  const [name, file, ...rest] = path.relative(clauthProfiles(), credentials).split(path.sep);
  return name !== '..' && file === 'credentials.json' && !rest.length ? name : undefined;
}

const claudeDir = () => expandHome(process.env.CLAUDE_CONFIG_DIR ?? '~/.claude');

/**
 * Accounts found on this machine: one login per clauth profile when clauth is in use (its profiles hold
 * the same credential file Claude Code writes), otherwise the login Claude Code is using, left unnamed
 * so the device names it in its own language.
 */
async function discoverAccounts() {
  const profilesDir = clauthProfiles();
  let names = [];
  try {
    names = (await readdir(profilesDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    // no clauth
  }
  const accounts = [];
  for (const name of names.sort()) {
    const credentials = path.join(profilesDir, name, 'credentials.json');
    try {
      if (JSON.parse(await readFile(credentials, 'utf8')).claudeAiOauth) accounts.push({ type: 'claude-account', name, credentials });
    } catch {
      // codex profiles and broken files have no Claude login
    }
  }
  if (accounts.length) return accounts;
  return [{ type: 'claude-account', credentials: path.join(claudeDir(), '.credentials.json') }];
}

/**
 * Sources to report, from `<stateDir>/config.json`, e.g.
 *   { "sources": [
 *       { "type": "claude-account", "name": "Pessoal", "credentials": "~/.claude/.credentials.json" },
 *       { "type": "claude-logs", "name": "Uso de API", "dir": "~/.claude" } ] }
 * Without a file: every account discovered on this machine plus this machine's Claude Code logs.
 */
export async function loadConfig() {
  let raw;
  try {
    raw = JSON.parse(await readFile(path.join(stateDir(), 'config.json'), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    raw = { sources: [...(await discoverAccounts()), { type: 'claude-logs', name: 'Uso de API', dir: claudeDir() }] };
  }
  return {
    intervalSec: raw.intervalSec ?? 30,
    sources: raw.sources.map((s) => {
      const credentials = s.credentials && expandHome(s.credentials);
      return { ...s, dir: s.dir && expandHome(s.dir), credentials, profile: credentials && clauthProfile(credentials) };
    }),
  };
}
