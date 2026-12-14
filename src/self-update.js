import { exec } from 'node:child_process';
import { promisify } from 'node:util';

// Through a shell, which on Windows also finds the `claude.cmd` of an npm install.
const COMMAND = 'claude plugin update clawd-usage@clawd-usage --scope user --json';
// A slow connection has to fetch the plugin, firmware included, and its dependencies.
const TIMEOUT_MS = 5 * 60_000;
// The switches with which people turn off Claude Code's own automatic updates.
const OFF = ['DISABLE_AUTOUPDATER', 'DISABLE_UPDATES', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'];

/** Whether to look for updates: only as an installed plugin, unless its `auto_update` option was turned off. */
export function wantsUpdates(env) {
  return !!env.CLAUDE_PLUGIN_ROOT && env.CLAUDE_PLUGIN_OPTION_AUTO_UPDATE !== 'false' && !OFF.some((name) => env[name]);
}

/**
 * Has Claude Code install the latest version of this plugin, if there is one, and resolves with what it says.
 * Claude Code updates plugins by itself only in terminal sessions, so people on the app would never get one.
 * The new version starts with the next session, which replaces the companion running then.
 */
export async function updatePlugin(env = process.env) {
  let stdout, failure;
  try {
    ({ stdout } = await promisify(exec)(COMMAND, { env, timeout: TIMEOUT_MS, windowsHide: true }));
  } catch (err) {
    failure = err;
    stdout = err.stdout ?? '';
  }
  let result = {};
  try {
    result = JSON.parse(stdout.trim().split('\n').at(-1));
  } catch {
    // no result line
  }
  if (result.outcome === 'ok') return result.message;
  throw new Error(result.message ?? failure?.message ?? 'no answer from Claude Code');
}
