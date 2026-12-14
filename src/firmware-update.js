import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Must match OTA_CHUNK in the firmware: the device reads exactly this much before acknowledging.
const CHUNK = 4096;
const TIMEOUTS = { readyMs: 20_000, ackMs: 10_000, doneMs: 20_000 };

export const bundledDir = () => path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'firmware');

/** True when version `a` ("x.y.z") is newer than `b`; a missing or unreadable `b` counts as older. */
export function newerThan(a, b) {
  const parse = (v) => (/^\d+\.\d+\.\d+$/.test(v ?? '') ? v.split('.').map(Number) : null);
  const x = parse(a), y = parse(b);
  if (!x) return false;
  if (!y) return true;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The firmware shipped with this package, encrypted ({ version, iv, tag, bin, ... }), or null when there is none. */
export function loadBundledFirmware(dir = bundledDir()) {
  let manifest, bin;
  try {
    manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    bin = readFileSync(path.join(dir, 'firmware.enc'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  const md5 = createHash('md5').update(bin).digest('hex');
  if (md5 !== manifest.md5) throw new Error(`bundled firmware ${manifest.version} is damaged (md5 ${md5})`);
  return { ...manifest, bin };
}

/**
 * Sends `image` to the device on `port`, reading its answers from `lines`: a request line, then the image in
 * CHUNK pieces, each sent once the device has written the previous one. Resolves once the device has opened
 * and installed it (it then restarts); rejects with the device's refusal, a stall or a disconnect.
 */
export function sendFirmware(port, lines, image, onProgress = () => {}, timeouts = TIMEOUTS) {
  return new Promise((resolve, reject) => {
    let sent = 0;
    let timer;
    const finish = (err) => {
      clearTimeout(timer);
      lines.off('data', onLine);
      port.off('close', onClose);
      if (err) reject(err);
      else resolve();
    };
    const expect = (ms, what) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(new Error(`device did not ${what}`)), ms);
    };
    const sendNext = () => {
      const chunk = image.bin.subarray(sent, sent + CHUNK);
      sent += chunk.length;
      port.write(chunk);
      expect(timeouts.ackMs, `acknowledge byte ${sent}`);
    };
    const onClose = () => finish(new Error('device disconnected during the update'));
    const onLine = (line) => {
      let ota;
      try {
        ota = JSON.parse(line).ota;
      } catch {
        return;
      }
      if (!ota) return;
      if (ota.error) finish(new Error(`device refused the update: ${ota.error}`));
      else if (ota.ready) sendNext();
      else if (ota.done) finish();
      else if (ota.at !== undefined) {
        if (ota.at !== sent) return finish(new Error(`device wrote ${ota.at} bytes, expected ${sent}`));
        onProgress(sent, image.bin.length);
        if (sent < image.bin.length) sendNext();
        else expect(timeouts.doneMs, 'confirm the update');
      }
    };
    lines.on('data', onLine);
    port.on('close', onClose);
    port.write(`${JSON.stringify({ ota: { size: image.bin.length, iv: image.iv, tag: image.tag } })}\n`);
    expect(timeouts.readyMs, 'get ready for the update');
  });
}
