#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { collect, ensureDaemon, runDaemon, sessionsDir, stopDaemon } from '../src/daemon.js';
import { buildFrame } from '../src/frame.js';
import { recordHookEvent } from '../src/sessions.js';

const USAGE = `clawd-usage <command>
  status   print the usage the device would receive, as JSON
  run      run in the foreground: find the device and keep it updated
           (--verbose also logs what the device reports, e.g. taps)
  start    run in the background (no-op when already running)
  stop     stop the background process
  hook     record a Claude Code hook event read from stdin (used by the plugin)`;

const cmd = process.argv[2];
switch (cmd) {
  case 'status':
    console.log(JSON.stringify(buildFrame(await collect(await loadConfig())), null, 2));
    break;
  case 'run':
    await runDaemon((msg) => console.log(`${new Date().toISOString()} ${msg}`), {
      verbose: process.argv.includes('--verbose'),
    });
    break;
  case 'start':
    console.log(`clawd-usage running (pid ${await ensureDaemon(fileURLToPath(import.meta.url))})`);
    break;
  case 'stop': {
    const stopped = await stopDaemon();
    console.log(stopped ? `stopped pid ${stopped.pid}` : 'not running');
    break;
  }
  case 'hook': {
    let raw = '';
    for await (const chunk of process.stdin) raw += chunk;
    try {
      await recordHookEvent(sessionsDir(), JSON.parse(raw));
    } catch {
      // Stay silent: hook output can reach the conversation, and a missed event only costs one session update.
    }
    break;
  }
  default:
    console.log(USAGE);
    process.exitCode = cmd ? 1 : 0;
}
