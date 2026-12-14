import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { deviceText } from './frame.js';

const TIMEOUT_MS = 15_000;

async function clauth(...args) {
  // A hook can start this daemon from a session with its own config folder; the device is about the global account.
  const { CLAUDE_CONFIG_DIR, ...env } = process.env;
  const { stdout } = await promisify(execFile)('clauth', args, { env, timeout: TIMEOUT_MS, windowsHide: true });
  return stdout.trim();
}

/** The clauth profile Claude Code is using now, or null without clauth. */
export async function activeProfile() {
  try {
    return await clauth('which');
  } catch {
    return null;
  }
}

/** Makes `profile` the account Claude Code uses; open sessions follow at their next request. */
export async function switchProfile(profile) {
  await clauth('switch', '--', profile);
}

/**
 * The account a line from the device asks to switch to, or null. The device sends the account's place in
 * `accounts` (the order of the frame) and its name, possibly cut short: both must match.
 */
export function requestedAccount(line, accounts) {
  let request;
  try {
    request = JSON.parse(line).switch;
  } catch {
    return null;
  }
  const account = accounts[request?.account];
  if (!account?.profile || !request.name) return null;
  return deviceText(account.name).startsWith(request.name) ? account : null;
}
