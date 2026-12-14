import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { summarize } from './aggregate.js';
import { activeProfile, requestedAccount, switchProfile } from './clauth.js';
import { loadConfig, stateDir } from './config.js';
import { AccountSource } from './account-source.js';
import { findDevice } from './device.js';
import { loadBundledFirmware, newerThan, sendFirmware } from './firmware-update.js';
import { Forecaster } from './forecast.js';
import { buildFrame } from './frame.js';
import { askRunning, claim, ensureRunning } from './instance.js';
import { LogReader } from './logs-source.js';
import { updatePlugin, wantsUpdates } from './self-update.js';
import { readSessions } from './sessions.js';
import { StatusSource } from './status-source.js';
import { VERSION } from './version.js';

// One week plus the longest possible open 5-hour window.
const LOOKBACK_MS = (7 * 24 + 5) * 3_600_000;
// How soon a plugged-in board is noticed; frames still go out every `intervalSec`.
const TICK_MS = 1_000;
// After a failed firmware update the device keeps working on its firmware; try again only after this long.
const UPDATE_RETRY_MS = 10 * 60_000;
const SELF_UPDATE_MS = 24 * 3_600_000;
export const sessionsDir = () => path.join(stateDir(), 'sessions');

/**
 * Reads every configured source once. Sources are cached in `cache` and reused across calls, so log
 * readers read only new lines and accounts keep their poll throttle.
 */
export async function collect(config, cache = new Map(), now = Date.now(), { logs = true } = {}) {
  const accounts = [];
  let local = null;
  if (!cache.has('forecast')) cache.set('forecast', new Forecaster());
  if (!cache.has('status')) cache.set('status', new StatusSource());
  const inUse = config.sources.some((s) => s.profile) ? await activeProfile() : null;
  for (const s of config.sources) {
    const key = `${s.type}:${s.name}`;
    if (s.type === 'claude-account') {
      if (!cache.has(key)) cache.set(key, new AccountSource(s));
      const a = await cache.get(key).read(now);
      const forecast = cache.get('forecast');
      accounts.push({
        ...a,
        windows: a.windows.map((w) => ({ ...w, ...forecast.observe(a.name, w, now) })),
        active: !!s.profile && s.profile === inUse,
        switchable: !!s.profile && inUse != null,
      });
    } else if (s.type === 'claude-logs' && logs && !local) {
      if (!cache.has(key)) cache.set(key, new LogReader(s.dir));
      const records = await cache.get(key).scan(now - LOOKBACK_MS);
      local = { name: s.name, summary: summarize(records, now) };
    }
  }
  return { accounts, local, sessions: await readSessions(sessionsDir(), now), status: await cache.get('status').read(now) };
}

// What the device shows of the sessions, without the times that change every second.
const sessionsKey = (s) => JSON.stringify([s.list.map((x) => [x.id, x.state, x.tool]), s.alert && [s.alert.kind, s.alert.at]]);

/** Installs the bundled firmware on `d`; false when it failed and the device kept its own. */
async function updateFirmware(d, firmware, log) {
  log(`updating device firmware ${d.firmware} -> ${firmware.version}`);
  let logged = 0;
  try {
    await sendFirmware(d.port, d.lines, firmware, (done, size) => {
      const pct = Math.floor((done / size) * 4) * 25;
      if (pct > logged) log(`firmware update ${(logged = pct)}%`);
    });
    log('device firmware updated; it restarts now');
    return true;
  } catch (err) {
    log(`firmware update failed: ${err.message}; the device keeps ${d.firmware}`);
    return false;
  }
}

/** `verbose` logs every line the device sends (taps, calibration results), not just its errors. */
export async function runDaemon(log = console.log, { verbose = false } = {}) {
  const leave = () => process.exit(0);
  if (!(await claim(VERSION, leave))) {
    log('already running');
    return;
  }
  process.on('SIGINT', leave);
  process.on('SIGTERM', leave);
  log(`companion ${VERSION} started`);
  if (wantsUpdates(process.env)) {
    const update = () => updatePlugin().then(log, (err) => log(`looking for updates failed: ${err.message.trim()}`));
    update();
    setInterval(update, SELF_UPDATE_MS);
  }

  const config = await loadConfig();
  let firmware = null;
  try {
    firmware = loadBundledFirmware();
  } catch (err) {
    log(err.message);
  }
  let updateFailedAt = -Infinity;
  const cache = new Map();
  const send = (d, frame) => {
    if (d.port.isOpen) d.port.write(`${JSON.stringify(frame)}\n`);
  };
  let device = null;
  let logsRead = false;
  let nextFrameAt = 0;
  let last = null;
  let sentSessions = '';
  const switchAccount = async (d, line) => {
    const account = requestedAccount(line, config.sources.filter((s) => s.type === 'claude-account'));
    let ok = false;
    try {
      if (!account) throw new Error('no such account');
      await switchProfile(account.profile);
      ok = true;
      log(`switched to account ${account.name}`);
    } catch (err) {
      log(`account switch failed: ${err.message.trim()}`);
    }
    send(d, { switch: { ok } });
    nextFrameAt = 0;
  };
  for (;;) {
    if (!device) {
      const d = await findDevice(log);
      if (d) {
        log(`device on ${d.path} (firmware ${d.firmware})`);
        d.lines.on('data', (line) => {
          if (verbose || line.includes('"error"')) log(`device: ${line.trim()}`);
          if (line.startsWith('{"switch":')) switchAccount(d, line);
        });
        // An unplug can land while a frame is being collected; its write error must not end the daemon.
        d.port.on('error', (err) => log(`device error: ${err.message}`));
        d.port.on('close', () => {
          log('device disconnected');
          if (device === d) device = null;
        });
        if (firmware && newerThan(firmware.version, d.firmware) && Date.now() - updateFailedAt >= UPDATE_RETRY_MS) {
          const updated = await updateFirmware(d, firmware, log);
          if (!updated) updateFailedAt = Date.now();
          // Updated, the board restarts into the new firmware; unplugged, it is gone. Either way, find it again.
          if (updated || !d.port.isOpen) {
            await new Promise((resolve) => (d.port.isOpen ? d.port.close(() => resolve()) : resolve()));
            await sleep(TICK_MS);
            continue;
          }
        }
        device = d;
        nextFrameAt = 0;
        // The first read of a week of transcripts takes tens of seconds: show the accounts meanwhile.
        if (!logsRead) send(d, buildFrame(await collect(config, cache, Date.now(), { logs: false })));
      }
    }
    if (device && Date.now() >= nextFrameAt) {
      const d = device;
      // Set before collecting, so an account switch meanwhile can still ask for a frame at once.
      nextFrameAt = Date.now() + config.intervalSec * 1000;
      last = await collect(config, cache);
      logsRead = true;
      send(d, buildFrame(last));
      sentSessions = sessionsKey(last.sessions);
    } else if (device && last) {
      // Hooks change sessions at any moment; someone waiting for an answer should not wait for the next frame.
      const sessions = await readSessions(sessionsDir());
      if (sessionsKey(sessions) !== sentSessions) {
        last = { ...last, sessions };
        send(device, buildFrame(last));
        sentSessions = sessionsKey(sessions);
      }
    }
    await sleep(TICK_MS);
  }
}

/** Keeps the daemon running in the background, replacing one from an older version; resolves with its pid. */
export async function ensureDaemon(binPath) {
  return ensureRunning(VERSION, async () => {
    await mkdir(stateDir(), { recursive: true });
    const out = openSync(path.join(stateDir(), 'daemon.log'), 'a');
    // It outlives the session: staying in the project's folder would keep Windows from deleting or renaming it.
    const child = spawn(process.execPath, [binPath, 'run'], { cwd: stateDir(), detached: true, stdio: ['ignore', out, out], windowsHide: true });
    child.unref();
    return child.pid;
  });
}

export const stopDaemon = () => askRunning({ stop: true });
