// The Node.js that runs these tools for the chat beside Kdenlive. That chat is not inside Claude
// Desktop, so it cannot use the one that Claude Desktop brings along.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HOME } from './bridge.mjs';

const WIN = process.platform === 'win32';
const VERSION = '24.24.0';
// As published in https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
const SHA256 = {
  x64: '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e',
  arm64: 'd195496fd982b3eb399836039a4e94a110c887aa500d33ac3e4c0a4f347de096',
};
export const own = path.join(HOME, 'node', VERSION, 'node.exe');

const works = (file) =>
  new Promise((done) => {
    execFile(file, ['-p', 'process.versions.node'], { timeout: 8000, windowsHide: true }, (e, out) => done(!e && Number(String(out).split('.')[0]) >= 18));
  });

export async function findNode() {
  const name = WIN ? 'node.exe' : 'node';
  const dirs = [WIN ? process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'nodejs') : '', ...(process.env.PATH || process.env.Path || '').split(path.delimiter)];
  const files = [...dirs.filter(Boolean).map((d) => path.join(d, name)), own];
  if (path.basename(process.execPath).toLowerCase() === name) files.push(process.execPath);
  for (const f of new Set(files)) {
    // Claude Desktop's own programs cannot be started from outside of it.
    if (/\\(WindowsApps|AnthropicClaude|Claude)\\/i.test(f) || !fs.existsSync(f)) continue;
    if (await works(f)) return f;
  }
  return null;
}

async function download(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(180000) });
    if (!r.ok) throw new Error(`the server answered ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  } catch (e) {
    // Some virus scanners and company networks open every connection with a certificate that only
    // Windows knows about. curl is a part of Windows and asks Windows.
    const curl = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe');
    if (!fs.existsSync(curl)) throw e;
    const { stdout } = await promisify(execFile)(curl, ['-sSfL', '--max-time', '300', url], { encoding: 'buffer', maxBuffer: 1 << 28, windowsHide: true });
    return stdout;
  }
}

/** Node.js itself, for a Windows computer that has none. Checked against the makers' checksum. */
export async function fetchNode() {
  const want = WIN && SHA256[process.arch];
  if (!want) throw new Error('There is no Node.js on this computer.');
  const tgz = await download(`https://registry.npmjs.org/node-win-${process.arch}/-/node-win-${process.arch}-${VERSION}.tgz`);
  const file = unpack(tgz, 'package/bin/node.exe');
  if (!file || crypto.createHash('sha256').update(file).digest('hex') !== want) throw new Error('The downloaded Node.js is not the published one, so it was not used.');
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(`${own}.part`, file);
  fs.renameSync(`${own}.part`, own);
  return own;
}

/** One file out of a .tgz. */
export function unpack(tgz, name) {
  const tar = zlib.gunzipSync(tgz);
  for (let at = 0; at + 512 <= tar.length; ) {
    const field = (from, n) => tar.toString('utf8', at + from, at + from + n).replace(/\0.*$/s, '').trim();
    const size = parseInt(field(124, 12), 8) || 0;
    if (!field(0, 100)) break;
    if (field(0, 100) === name) return tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return null;
}
