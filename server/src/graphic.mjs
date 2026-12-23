// Motion graphics that Kdenlive has no tools for: a web page (HTML, SVG, CSS, canvas) is
// stepped through frame by frame in a hidden browser and saved as a clip with transparency.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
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

// The browser is driven through two private pipes: no network port, nothing for a firewall to ask about.
class Page {
  #id = 0;
  #wait = new Map();
  #rest = [];
  constructor(process) {
    this.process = process;
    const [, , , input, output] = process.stdio;
    this.input = input;
    input.on('error', () => {});
    output.on('error', () => {});
    output.on('data', (d) => this.#read(d));
    const gone = () => {
      this.gone = true;
      for (const w of this.#wait.values()) w.reject(new KdenliveError('refused', 'The browser that draws the graphic closed.'));
      this.#wait.clear();
    };
    process.on('error', gone);
    process.on('exit', gone);
  }
  // Messages end with a zero byte and can span many chunks.
  #read(d) {
    for (let end; (end = d.indexOf(0)) >= 0; d = d.subarray(end + 1)) {
      const m = JSON.parse(Buffer.concat([...this.#rest, d.subarray(0, end)]).toString());
      this.#rest = [];
      const w = this.#wait.get(m.id);
      this.#wait.delete(m.id);
      if (w) m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
    }
    if (d.length) this.#rest.push(d);
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (this.gone) return reject(new KdenliveError('refused', 'The browser that draws the graphic closed.'));
      const id = ++this.#id;
      this.#wait.set(id, { resolve, reject });
      this.input.write(JSON.stringify({ id, method, params, sessionId: this.session }) + '\0');
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) refuse(`The graphic's script failed: ${(r.exceptionDetails.exception?.description || r.exceptionDetails.text).split('\n')[0]}`);
    return r.result.value;
  }
}

async function openPage(dir, W, H) {
  const flags = ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${path.join(dir, 'browser')}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--force-color-profile=srgb', `--window-size=${W},${H}`];
  if (process.getuid?.() === 0) flags.push('--no-sandbox');
  const page = new Page(spawn(browser(), [...flags, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true }));
  const start = (async () => {
    for (;;) {
      const target = (await page.send('Target.getTargets')).targetInfos.find((t) => t.type === 'page');
      if (target) return (await page.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
      await sleep(100);
    }
  })();
  start.catch(() => {});
  page.session = await Promise.race([start, sleep(20000)]).catch(() => null);
  if (page.session) return page;
  page.process.kill();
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
  let page;
  let enc;
  try {
    page = await openPage(dir, W, H);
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
    page?.process.kill();
    await sleep(200);
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* swept later */
    }
  }
}
