// Motion graphics that Kdenlive has no tools for: a web page (HTML, SVG, CSS, canvas) is
// stepped through frame by frame in a hidden browser and saved as a clip with transparency.
//
// Speed matters here, as the user is watching. One browser serves all graphics and stays for a
// while; several tabs draw frames side by side; and a stretch where nothing moves is drawn once.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { KdenliveError } from './bridge.mjs';
import { scratch, tool } from './launch.mjs';
import { freeName, mediaFolder } from './look.mjs';
import { projectInfo } from './project.mjs';
import { styled } from './styles.mjs';
import { toFrames } from './time.mjs';

const refuse = (m) => {
  throw new KdenliveError('refused', m);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function program() {
  const e = process.env;
  const win = [e['ProgramFiles(x86)'], e.ProgramFiles, e.LOCALAPPDATA].filter(Boolean).flatMap((r) => [path.join(r, 'Microsoft/Edge/Application/msedge.exe'), path.join(r, 'Google/Chrome/Application/chrome.exe')]);
  const nix = (e.PATH || '').split(':').flatMap((d) => ['microsoft-edge', 'google-chrome', 'chromium', 'chromium-browser'].map((n) => path.join(d, n)));
  const hit = [e.KDENLIVE_MCP_BROWSER, ...(process.platform === 'win32' ? win : nix)].find((p) => p && fs.existsSync(p));
  return hit || refuse('Microsoft Edge or Google Chrome is needed for this kind of graphic, and neither was found.');
}

// Runs in the page before anything of its own. The page's clock stands still; only __to moves it,
// one frame after the other, so a page that draws with its own loop or timers is exact as well.
// Chance is the same in every tab: they draw parts of one film.
function clockwork(fps) {
  let now = 0;
  let at = -1;
  let seed = 7;
  let last = 0;
  let driven = false; // the page moves things by script, so every frame before this one has to run too
  let hidden = false;
  let changes = 0;
  let seen = 0;
  const later = new Map();
  const born = new Map();
  const RealDate = Date;
  const start = 1767225600000;
  const pause = window.setTimeout.bind(window);
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  performance.now = () => now;
  window.Date = class extends RealDate {
    constructor(...a) {
      super(...(a.length ? a : [start + now]));
    }
    static now() {
      return start + now;
    }
  };
  const plan = (job) => {
    driven = true;
    later.set(++last, job);
    return last;
  };
  window.requestAnimationFrame = (f) => plan({ f });
  window.setTimeout = (f, ms = 0, ...a) => plan({ f: () => typeof f === 'function' && f(...a), due: now + Math.max(0, +ms || 0) });
  window.setInterval = (f, ms = 0, ...a) => plan({ f: () => f(...a), due: now + Math.max(1, +ms || 0), every: Math.max(1, +ms || 0) });
  window.cancelAnimationFrame = window.clearTimeout = window.clearInterval = (n) => void later.delete(n);
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (o) {
    hidden = true;
    return attach.call(this, o);
  };
  const watch = new MutationObserver((l) => (changes += l.length));
  watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  const due = () => {
    for (let n = 0; n < 1000; n++) {
      const next = [...later].filter(([, j]) => j.due !== undefined && j.due <= now).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) return;
      const [id, j] = next;
      if (j.every) j.due += j.every;
      else later.delete(id);
      j.f();
    }
  };
  const pose = () => {
    for (const a of document.getAnimations()) {
      if (born.has(a)) continue;
      a.pause();
      born.set(a, now);
    }
    for (const [a, since] of born) a.currentTime = now - since;
    for (const s of document.querySelectorAll('svg')) {
      s.pauseAnimations?.();
      s.setCurrentTime?.(now / 1000);
    }
  };
  const step = async (f) => {
    now = (f / fps) * 1000;
    due();
    for (const [id, j] of [...later]) {
      if (j.due === undefined && later.delete(id)) j.f(now);
    }
    if (typeof window.seek === 'function') {
      let busy = true;
      const done = Promise.resolve(window.seek(f / fps)).finally(() => (busy = false));
      for (let n = 0; busy && n < 200; n++) {
        await Promise.race([done, new Promise((r) => pause(r, n ? 1 : 0))]);
        due();
      }
      await done;
    }
    at = f;
    pose();
  };
  window.__to = async (f) => {
    if (at < 0) await step(0);
    if (driven || typeof window.seek === 'function') {
      while (at < f) await step(at + 1);
    } else {
      at = f;
      now = (f / fps) * 1000;
      pose();
    }
  };
  // Whether the page itself paints the whole frame, so that nothing shines through.
  const covers = () => {
    const [root, body] = [document.documentElement, document.body].map((e) => getComputedStyle(e));
    const bare = root.backgroundColor === 'rgba(0, 0, 0, 0)' && root.backgroundImage === 'none';
    const faded = [root, body].some((s) => s.opacity !== '1' || s.filter !== 'none' || s.maskImage !== 'none' || s.clipPath !== 'none');
    return !faded && /^rgb\(/.test((bare ? body : root).backgroundColor);
  };
  // The frames at which the picture can differ from the one before.
  window.__scan = async (count) => {
    const began = RealDate.now();
    const frames = [];
    let before = null;
    let html = '';
    let solid = true;
    for (let f = 0; f < count; f++) {
      if (RealDate.now() - began > 500 || hidden || document.querySelector('canvas,video,iframe,animate,animateTransform,animateMotion,animateColor,set')) {
        while (f < count) frames.push(f++);
        solid &&= covers() && !driven && typeof window.seek !== 'function';
        break;
      }
      await window.__to(f);
      solid &&= covers();
      changes += watch.takeRecords().length;
      // Often a script sets every frame what is already there; that is no change.
      if (changes) {
        const now = document.documentElement.outerHTML;
        if (now !== html) seen++;
        html = now;
        changes = 0;
      }
      const look = [...born.keys()].map((a) => {
        const t = a.effect?.getComputedTiming();
        return t ? `${t.progress}/${t.currentIteration}` : '';
      });
      const sign = `${seen} ${look.join()}`;
      if (sign !== before) frames.push(f);
      before = sign;
    }
    return { frames, solid };
  };
}

// The browser is driven through two private pipes: no network port, nothing for a firewall to ask about.
class Browser {
  #id = 0;
  #wait = new Map();
  #rest = [];
  constructor() {
    this.dir = scratch(`browser-${crypto.randomUUID()}`);
    const flags = ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${this.dir}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--force-color-profile=srgb', '--disable-background-networking', '--disable-component-update', '--disable-sync'];
    // Draw as fast as it goes; by itself it waits for a screen that is not there.
    flags.push('--disable-gpu-vsync', '--disable-frame-rate-limit', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding');
    if (process.getuid?.() === 0) flags.push('--no-sandbox');
    this.process = spawn(program(), [...flags, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
    const [, , , input, output] = this.process.stdio;
    this.input = input;
    input.on('error', () => {});
    output.on('error', () => {});
    output.on('data', (d) => this.#read(d));
    const gone = () => {
      this.gone = true;
      for (const w of this.#wait.values()) w.reject(new KdenliveError('refused', 'The browser that draws the graphic closed.'));
      this.#wait.clear();
      fs.rm(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }, () => {});
    };
    this.process.on('error', gone);
    this.process.on('exit', gone);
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
  send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      if (this.gone) return reject(new KdenliveError('refused', 'The browser that draws the graphic closed.'));
      const id = ++this.#id;
      this.#wait.set(id, { resolve, reject });
      this.input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  async ready() {
    const answer = await Promise.race([this.send('Browser.getVersion').catch(() => null), sleep(25000)]);
    if (answer) return this;
    this.process.kill();
    return refuse('The browser did not start.');
  }
}

class Tab {
  static async open(browser) {
    const t = new Tab();
    t.browser = browser;
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', newWindow: true });
    t.session = (await browser.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    await t.send('Page.enable');
    await t.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    return t;
  }
  send(method, params) {
    return this.browser.send(method, params, this.session);
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) refuse(`The graphic's script failed: ${(r.exceptionDetails.exception?.description || r.exceptionDetails.text).split('\n')[0]}`);
    return r.result.value;
  }
  async load(film) {
    this.film = null;
    if (this.script) await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.script });
    this.script = (await this.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${clockwork})(${film.fps})` })).identifier;
    await this.send('Emulation.setDeviceMetricsOverride', { width: film.W, height: film.H, deviceScaleFactor: 1, mobile: false });
    await this.send('Page.navigate', { url: film.url });
    for (let i = 0; i < 400 && (await this.eval(`document.readyState + ' ' + (location.href === ${JSON.stringify(film.url)})`)) !== 'complete true'; i++) await sleep(i < 20 ? 5 : 25);
    await this.eval('document.fonts.ready.then(() => 1)');
    this.film = film;
  }
  async draw(film, frame) {
    if (this.film !== film) await this.load(film);
    await this.eval(`window.__to(${frame})`);
    return (await this.send('Page.captureScreenshot', { ...(film.solid ? { format: 'jpeg', quality: 95 } : { format: 'png' }), optimizeForSpeed: true })).data;
  }
}

// The studio: one browser, a few tabs, and the films they work on, the oldest first.
const TABS = Math.max(1, Math.min(4, (os.availableParallelism?.() ?? os.cpus().length) - 1));
const films = [];
let studio = null;
let closing;

export function warm() {
  clearTimeout(closing);
  if (!studio || studio.browser?.gone) {
    const mine = (studio = { tabs: [], working: 0 });
    mine.open = (async () => {
      mine.browser = new Browser();
      await mine.browser.ready();
      mine.tabs.push(await Tab.open(mine.browser));
    })();
    mine.open.catch(() => studio === mine && (studio = null));
  }
  rest();
  return studio;
}

let over = false;
function rest() {
  clearTimeout(closing);
  closing = setTimeout(() => {
    if (films.length) return rest();
    studio?.browser?.process.kill();
    studio = null;
  }, over ? 300 : 90000);
  closing.unref();
}

/** Nobody will ask for another film: the browser goes as soon as the last one is drawn. */
export function finish() {
  over = true;
  rest();
}

const open = (f) => !f.failed && f.next < f.frames.length && f.next - f.saved < 60;
// Films that are drawn at the same time share the tabs evenly. A tab otherwise stays with its film,
// as going to another one means loading that page.
function pick(mine) {
  const least = films.filter(open).sort((a, b) => a.hands - b.hands)[0];
  return mine && open(mine) && mine.hands <= least.hands + 1 ? mine : least;
}

async function work(place, n) {
  let film;
  const take = (next) => {
    if (film) film.hands--;
    if (next) next.hands++;
    return (film = next);
  };
  try {
    place.tabs[n] ??= await Tab.open(place.browser);
    while (take(pick(film))) {
      const i = film.next++;
      try {
        film.take(i, await place.tabs[n].draw(film, film.frames[i]));
      } catch (e) {
        film.fail(e);
      }
    }
  } catch (e) {
    for (const f of films) f.fail(e);
  } finally {
    take(null);
    place.busy.delete(n);
  }
}
function hands() {
  const place = studio;
  if (!place?.browser) return;
  place.busy ??= new Set();
  for (let n = 0; n < TABS; n++) {
    if (place.busy.has(n) || !films.some(open)) continue;
    place.busy.add(n);
    work(place, n);
  }
}

/** Draw a page as a film and hand its frames over in order. */
async function shoot({ url, W, H, fps, count, begin, take }) {
  const film = { url, W, H, fps, frames: [], next: 0, saved: 0, hands: 0, waiting: new Map() };
  const place = warm();
  await place.open;
  // One look through the whole film tells where nothing moves.
  const tab = await Tab.open(place.browser);
  try {
    await tab.load(film);
    Object.assign(film, await tab.eval(`window.__scan(${count})`));
  } finally {
    tab.send('Page.close').catch(() => {});
  }
  begin(film);
  let timer;
  try {
    await new Promise((resolve, reject) => {
      const stuck = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          film.fail(new KdenliveError('refused', 'The graphic takes too long to draw; its script may be stuck in a loop.'));
          place.browser.process.kill();
        }, 45000);
      };
      film.fail = (e) => {
        film.failed = true;
        reject(e);
      };
      let handing = false;
      film.take = async (i, picture) => {
        film.waiting.set(i, picture);
        stuck();
        if (handing) return;
        handing = true;
        try {
          while (film.waiting.has(film.saved) && !film.failed) {
            const next = film.waiting.get(film.saved);
            film.waiting.delete(film.saved);
            await take(next, film.saved);
            film.saved++;
            hands();
          }
          if (film.saved === film.frames.length) resolve();
        } catch (e) {
          film.fail(e);
        }
        handing = false;
      };
      stuck();
      films.push(film);
      hands();
    });
  } finally {
    clearTimeout(timer);
    films.splice(films.indexOf(film), 1);
    rest();
  }
}

/** Where each drawn frame starts, for the encoder: longer holds as one step in time, short ones by repeating the frame. */
export function holds(frames, count) {
  const repeat = frames.map(() => 1);
  let gaps = [];
  for (let least = 4; ; least *= 2) {
    gaps = [];
    let sent = 0;
    frames.forEach((f, i) => {
      const length = (frames[i + 1] ?? count) - f;
      const long = length >= least && i + 1 < frames.length;
      repeat[i] = long || i + 1 === frames.length ? 1 : length;
      sent += repeat[i];
      if (long) gaps.push([sent, length - 1]);
    });
    if (gaps.length <= 300) break;
  }
  return { repeat, times: ['N', ...gaps.map(([n, by]) => `gte(N\\,${n})*${by}`)].join('+') };
}

export const page = (html, W, H) =>
  /<html[\s>]/i.test(html) ? html : `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:transparent;font-family:"Segoe UI",system-ui,sans-serif}</style></head><body>${html}</body></html>`;

export async function graphic(c, a, watch = () => {}) {
  const { duration, name } = a;
  const { fps, W, H } = await projectInfo(c);
  const count = toFrames(duration ?? 4, fps);
  if (!(count >= 1)) refuse('graphic needs a duration.');
  if (count > fps * 60) refuse('A single graphic can be at most 60 seconds; make several.');
  const html = a.style ? styled(a, W, H, count / fps) : a.html;
  if (!html || !/[<]/.test(html)) refuse('graphic needs a style, or html: a page or fragment drawn for the full frame.');
  const dir = scratch(crypto.randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, 'graphic.html');
  fs.writeFileSync(src, page(html, W, H));
  let out;
  let enc;
  let ended;
  let err = '';
  let times;
  let total = 1;
  let shown = 0;
  try {
    await shoot({
      url: pathToFileURL(src).href, W, H, fps, count,
      begin: ({ frames, solid }) => {
        times = holds(frames, count);
        total = frames.length;
        out = freeName(mediaFolder(c), name || 'graphic', solid ? '.mp4' : '.mov');
        fs.writeFileSync(out, ''); // the name is taken: another graphic may be drawn at the same time
        const rate = String(fps);
        const film = `setpts=${times.times},fps=${rate},tpad=stop=-1:stop_mode=clone`;
        // See-through pictures need a format with transparency, and those are large.
        const as = solid
          ? ['-vf', `${film},scale=in_range=full:in_color_matrix=bt601:out_range=tv:out_color_matrix=bt709:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-g', '12', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709']
          : ['-vf', film, '-c:v', 'qtrle', '-pix_fmt', 'argb'];
        enc = spawn(tool(c.inst, 'ffmpeg'), ['-y', '-v', 'error', '-f', 'image2pipe', '-c:v', solid ? 'mjpeg' : 'png', '-framerate', rate, '-i', '-', ...as, '-frames:v', String(count), '-r', rate, out], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
        enc.stderr.on('data', (d) => (err += d));
        enc.stdin.on('error', () => {});
        ended = new Promise((r) => enc.on('close', r));
        enc.on('error', () => {});
      },
      take: async (picture, i) => {
        const data = Buffer.from(picture, 'base64');
        for (let n = 0; n < times.repeat[i]; n++) {
          if (!enc.stdin.write(data)) await Promise.race([new Promise((r) => enc.stdin.once('drain', r)), ended]);
        }
        if (enc.exitCode !== null) refuse(`The graphic could not be saved: ${err.trim().slice(-300)}`);
        // The picture that stays in the chat is from the middle: at the end most graphics fade out.
        const middle = Math.floor(total * 0.6);
        const news = i === middle || (i < middle && Date.now() - shown > 250);
        if (news) shown = Date.now();
        watch((i + 1) / total, news ? picture : undefined);
      },
    });
    enc.stdin.end();
    if ((await ended) !== 0) refuse(`The graphic could not be saved: ${err.trim().slice(-300)}`);
    fs.copyFileSync(src, out.replace(/\.\w+$/, '.html')); // so it can be changed later
    return { file: out, frames: count, drawn: total };
  } catch (e) {
    enc?.kill();
    await ended;
    if (out) fs.rmSync(out, { force: true });
    throw e;
  } finally {
    fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }, () => {});
  }
}
