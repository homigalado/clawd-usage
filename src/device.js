import { ReadlineParser, SerialPort } from 'serialport';

// USB-serial bridges ESP32 boards ship with: WCH CH340, Silicon Labs CP210x, Espressif native USB, FTDI.
const BRIDGE_VIDS = new Set(['1a86', '10c4', '303a', '0403']);
const HANDSHAKE_MS = 6000;
// Opening a port resets most ESP32 boards, so one that never answered is retried only this often.
const QUIET_RETRY_MS = 30_000;
const quietSince = new Map(); // path -> when it last failed to answer
const reported = new Map(); // path -> last open error logged, so a lasting one is logged once

/** Opens `path` and resolves with the device once it answers the hub hello, or rejects. */
function handshake(path) {
  return new Promise((resolve, reject) => {
    const port = new SerialPort({ path, baudRate: 115200, autoOpen: false });
    const lines = port.pipe(new ReadlineParser({ delimiter: '\n' }));
    let poll;
    const fail = (err) => {
      clearInterval(poll);
      clearTimeout(timer);
      if (port.isOpen) port.close(() => reject(err));
      else reject(err);
    };
    const timer = setTimeout(() => fail(Object.assign(new Error(`${path}: no hub hello`), { code: 'NO_HELLO' })), HANDSHAKE_MS);
    lines.on('data', (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return; // boot ROM noise and debug prints
      }
      if (msg.hello !== 'ai-usage-hub') return;
      clearInterval(poll);
      clearTimeout(timer);
      resolve({ port, lines, path, firmware: msg.fw });
    });
    port.open((err) => {
      if (err) return fail(err);
      // bindings-cpp resumes a waiting read from a native callback that leaves promise jobs queued (Node 26), so
      // input sat until the next write: an immediate makes Node run them now. Windows has no poller and no such wait.
      port.port?.poller?.on('readable', () => setImmediate(() => {}));
      // Opening toggles DTR/RTS, which resets most ESP32 boards; keep asking until it has booted.
      poll = setInterval(() => port.write('?\n'), 500);
    });
  });
}

/** `log` hears why a port could not be opened (busy, no permission), once per path and cause. */
export async function findDevice(log = () => {}) {
  const candidates = (await SerialPort.list()).filter((p) => BRIDGE_VIDS.has((p.vendorId ?? '').toLowerCase()));
  for (const c of candidates) {
    if (Date.now() - (quietSince.get(c.path) ?? -Infinity) < QUIET_RETRY_MS) continue;
    try {
      const device = await handshake(c.path);
      quietSince.delete(c.path);
      reported.delete(c.path);
      return device;
    } catch (err) {
      if (err.code === 'NO_HELLO') quietSince.set(c.path, Date.now());
      else if (reported.get(c.path) !== err.message) {
        reported.set(c.path, err.message);
        log(`device port: ${err.message}`);
      }
    }
  }
  return null;
}
