// Motion graphics that Kdenlive has no tools for: a web page (HTML, SVG, CSS, canvas) is
// stepped through frame by frame in a hidden browser and saved as a clip with transparency.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import WebSocket from 'ws';
import { KdenliveError } from './bridge.mjs';
import { scratch, tool } from './launch.mjs';
import { freeName, mediaFolder } from './look.mjs';
import { projectInfo } from './project.mjs';
import { toFrames } from './time.mjs';

const refuse = (m) => {
  throw new KdenliveError('refused', m);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function browser() {
  const e = process.env;
  const win = [e['ProgramFiles(x86)'], e.ProgramFiles, e.LOCALAPPDATA].filter(Boolean).flatMap((r) => [path.join(r, 'Microsoft/Edge/Application/msedge.exe'), path.join(r, 'Google/Chrome/Application/chrome.exe')]);
  const nix = (e.PATH || '').split(':').flatMap((d) => ['microsoft-edge', 'google-chrome', 'chromium', 'chromium-browser'].map((n) => path.join(d, n)));
  const hit = [e.KDENLIVE_MCP_BROWSER, ...(process.platform === 'win32' ? win : nix)].find((p) => p && fs.existsSync(p));
  return hit || refuse('Microsoft Edge or Google Chrome is needed for this kind of graphic, and neither was found.');
}

class Page {
  #id = 0;
  #wait = new Map();
  constructor(ws) {
    this.ws = ws;
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      const w = this.#wait.get(m.id);
      if (w) {
        this.#wait.delete(m.id);
        m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
      }
    });
    ws.on('close', () => {
      for (const w of this.#wait.values()) w.reject(new Error('the browser closed'));
      this.#wait.clear();
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.#id;
      this.#wait.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) refuse(`The graphic's script failed: ${(r.exceptionDetails.exception?.description || r.exceptionDetails.text).split('\n')[0]}`);
    return r.result.value;
  }
}

async function openPage(dir, W, H) {
  const profile = path.join(dir, 'browser');
  const p = spawn(browser(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--force-color-profile=srgb', `--window-size=${W},${H}`, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const file = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    await sleep(100);
    if (p.exitCode !== null) break;
    const port = fs.existsSync(file) && parseInt(fs.readFileSync(file, 'utf8'), 10);
    if (!port) continue;
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
    const page = pages.find((x) => x.type === 'page');
    if (!page) continue;
    const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 256 << 20 });
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
    return { page: new Page(ws), process: p };
  }
  p.kill();
  return refuse('The browser did not start.');
}

// Freeze every clock on the page at t seconds; a page may add its own seek(t) for canvas work.
const SEEK = `window.__seek = async (t) => {
  for (const a of document.getAnimations()) { a.pause(); a.currentTime = t * 1000; }
  for (const s of document.querySelectorAll('svg')) { s.pauseAnimations?.(); s.setCurrentTime?.(t); }
  if (typeof window.seek === 'function') await window.seek(t);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}`;

export async function graphic(c, { html, duration, name }) {
  const { fps, W, H } = await projectInfo(c);
  const count = toFrames(duration ?? 4, fps);
  if (!(count >= 1)) refuse('graphic needs a duration.');
  if (count > fps * 60) refuse('A single graphic can be at most 60 seconds; make several.');
  if (!html || !/[<]/.test(html)) refuse('graphic needs html: a page or fragment drawn for the full frame.');
  const dir = scratch(crypto.randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  const doc = /<html[\s>]/i.test(html) ? html : `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:transparent;font-family:"Segoe UI",system-ui,sans-serif}</style></head><body>${html}</body></html>`;
  const src = path.join(dir, 'graphic.html');
  fs.writeFileSync(src, doc);
  const out = freeName(mediaFolder(c), name || 'graphic', '.mov');
  let b;
  let enc;
  try {
    b = await openPage(dir, W, H);
    const { page } = b;
    await page.send('Page.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await page.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    await page.send('Page.navigate', { url: pathToFileURL(src).href });
    for (let i = 0; i < 100 && (await page.eval('document.readyState')) !== 'complete'; i++) await sleep(50);
    await page.eval('document.fonts.ready.then(() => 1)');
    await page.eval(SEEK);
    enc = spawn(tool(c.inst, 'ffmpeg'), ['-y', '-v', 'error', '-f', 'image2pipe', '-c:v', 'png', '-framerate', String(fps), '-i', '-', '-c:v', 'qtrle', '-pix_fmt', 'argb', '-r', String(fps), out], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    enc.stderr.on('data', (d) => (err += d));
    enc.stdin.on('error', () => {});
    const ended = new Promise((r) => enc.on('close', r));
    for (let f = 0; f < count; f++) {
      await page.eval(`window.__seek(${f / fps})`);
      const { data } = await page.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
      if (!enc.stdin.write(Buffer.from(data, 'base64'))) await Promise.race([new Promise((r) => enc.stdin.once('drain', r)), ended]);
    }
    enc.stdin.end();
    if ((await ended) !== 0) refuse(`The graphic could not be saved: ${err.trim().slice(-300)}`);
    fs.copyFileSync(src, out.replace(/\.mov$/, '.html')); // so it can be changed later
    return { file: out, frames: count };
  } catch (e) {
    enc?.kill();
    fs.rmSync(out, { force: true });
    throw e;
  } finally {
    b?.page.ws.close();
    b?.process.kill();
    await sleep(200);
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* swept later */
    }
  }
}
