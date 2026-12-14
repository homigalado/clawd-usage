import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { stateDir } from './config.js';
import { newerThan } from './firmware-update.js';

// The old companion leaves at once when asked; one that takes longer is stuck.
const ANSWER_MS = 5_000;

// A local socket instead of a pid file: after a reboot a saved pid may belong to any other program, and a newer
// companion stops the one it finds.
function address() {
  if (process.platform !== 'win32') return path.join(stateDir(), 'daemon.sock');
  return `\\\\.\\pipe\\clawd-usage-${createHash('md5').update(stateDir()).digest('hex').slice(0, 12)}`;
}

/** The running companion as { pid, version }, or null. With `stop` it is asked to leave, and is gone once this resolves. */
export function askRunning({ stop = false } = {}) {
  return new Promise((resolve, reject) => {
    let heard = '';
    const socket = net.connect(address());
    socket.setEncoding('utf8');
    socket.setTimeout(ANSWER_MS, () => socket.destroy(new Error('the running companion does not answer')));
    socket.on('data', (chunk) => {
      heard += chunk;
      if (heard.endsWith('\n')) socket.end(stop ? 'stop\n' : '');
    });
    socket.on('error', (err) => {
      if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') resolve(null);
      else if (err.code !== 'ECONNRESET') reject(err);
    });
    socket.on('close', () => resolve(heard ? JSON.parse(heard) : null));
  });
}

/** Makes this process the one running companion until it exits; false when there already is one. */
export async function claim(version, onStop) {
  await mkdir(stateDir(), { recursive: true });
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    socket.on('error', () => {}); // the other side may vanish at any moment
    socket.setEncoding('utf8');
    socket.on('data', (said) => said === 'stop\n' && onStop());
    socket.on('end', () => socket.end());
    socket.write(`${JSON.stringify({ pid: process.pid, version })}\n`);
  });
  const listen = () =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(address(), resolve);
    });
  try {
    await listen();
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    if (await askRunning()) return false;
    rmSync(address()); // left behind by one that was killed
    await listen();
  }
  if (process.platform !== 'win32') process.on('exit', () => rmSync(address(), { force: true }));
  return true;
}

/** Runs `start` (which returns a pid) unless this version or a newer one is running; an older one is stopped first. */
export async function ensureRunning(version, start) {
  const running = await askRunning();
  if (running && !newerThan(version, running.version)) return running.pid;
  if (running) await askRunning({ stop: true });
  return start();
}
