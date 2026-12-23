// Matching the colours of clips by measuring them: how light and dark the pictures of a clip are in
// red, green and blue, and the lift/gamma/gain that brings one clip to the look of another.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { KdenliveError } from './bridge.mjs';

const [W, H] = [64, 36];
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Small pictures of a file at some moments (seconds), as red, green and blue from 0 to 1 in a row. */
function pictures(ffmpeg, file, moments) {
  const one = (t) =>
    new Promise((done) => {
      const args = ['-v', 'error', '-threads', '2', ...(t === null ? [] : ['-ss', t.toFixed(3)]), '-i', file, '-frames:v', '1', '-an', '-vf', `scale=${W}:${H}:flags=area,format=rgb24`, '-f', 'rawvideo', '-'];
      execFile(ffmpeg, args, { encoding: 'buffer', maxBuffer: 1 << 24, timeout: 30000, windowsHide: true }, (e, out) => done(out?.length >= W * H * 3 ? out.subarray(0, W * H * 3) : null));
    });
  return Promise.all(moments.map(one)).then((all) => Float32Array.from(Buffer.concat(all.filter(Boolean)), (x) => x / 255));
}

/** What lift/gamma/gain makes of a value, as Kdenlive's effect computes it. */
export const graded = (x, { lift = 0, gamma = 1, gain = 1 }) => {
  const y = x ** (1 / 2.2);
  return clamp(Math.max(0, y + lift * (1 - y)) ** (2.2 / gamma) * gain ** (1 / gamma), 0, 1);
};

const PARTS = [0.03, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 0.97];
/** The look of some pixels: how dark their darkest part is, how light the next one, and so on, for {r, g, b} and brightness y. */
export function lookOf(px, grade) {
  const all = { r: [], g: [], b: [], y: [] };
  for (let n = 0; n + 2 < px.length; n += 3) {
    const [r, g, b] = grade ? [0, 1, 2].map((c) => graded(px[n + c], grade[c])) : [px[n], px[n + 1], px[n + 2]];
    all.r.push(r);
    all.g.push(g);
    all.b.push(b);
    all.y.push(luma(r, g, b));
  }
  return Object.fromEntries(Object.entries(all).map(([c, v]) => [c, (v.sort((a, b) => a - b), PARTS.map((p) => v[Math.floor(p * (v.length - 1))]))]));
}

// The lift, gamma and gain that bring one row of values closest to another, near a starting point.
const LIMITS = { lift: [-0.15, 0.15], gamma: [0.7, 1.45], gain: [0.5, 2.2] };
const PLAIN = { lift: 0, gamma: 1, gain: 1 };
function fit(is, want, near = PLAIN) {
  const off = (o) => is.reduce((s, x, n) => s + (graded(x, o) - want[n]) ** 2, 0) / is.length;
  const cost = (o) => off(o) + 0.0004 * (((o.lift - near.lift) / 0.1) ** 2 + (Math.log(o.gamma / near.gamma) / 0.3) ** 2 + (Math.log(o.gain / near.gain) / 0.5) ** 2);
  let best = { ...near };
  let least = cost(best);
  for (let step = 0.16; step > 0.001; ) {
    let better = false;
    for (const k of ['gain', 'gamma', 'lift']) {
      for (const sign of [1, -1]) {
        const o = { ...best, [k]: clamp(k === 'lift' ? best.lift + (sign * step) / 3 : best[k] * (1 + sign * step), ...LIMITS[k]) };
        const c = cost(o);
        if (c < least - 1e-9) [best, least, better] = [o, c, true];
      }
    }
    if (!better) step /= 2;
  }
  return { ...best, off: Math.sqrt(off(best)) };
}

/** What brings one look to another: {grade: [r, g, b], sure: 0 to 1}. Where two clips show different
 *  things, their measures say little about the camera, so it then only goes part of the way. */
export function balance(is, want, strength) {
  const y = fit(is.y, want.y);
  const each = ['r', 'g', 'b'].map((c) => fit(is[c], want[c], y));
  const worst = Math.max(y.off, ...each.map((e) => e.off));
  const sure = strength === undefined ? clamp(1.3 - worst / 0.1, 0.3, 1) : clamp(Number(strength), 0, 1);
  // A different brightness is mostly the camera. A different colour is only then, when the rest is alike.
  const mix = (k, e) => (k === 'lift' ? (y.lift + (e.lift - y.lift) * sure) * sure : ((y[k] * (e[k] / y[k]) ** sure) ** sure));
  return { sure, grade: each.map((e) => ({ lift: mix('lift', e), gamma: mix('gamma', e), gain: mix('gain', e) })) };
}

const known = new Map();
/** How a clip of the timeline looks in its file, before any effect. */
export function lookOfClip(ffmpeg, i, file, still, fps) {
  if (!file || !fs.existsSync(file)) throw new KdenliveError('refused', `${i.name} has no picture file to measure.`);
  const key = `${file}|${fs.statSync(file).mtimeMs}|${i.in}|${i.duration}|${i.speed}`;
  if (!known.has(key)) {
    if (known.size > 500) known.delete(known.keys().next().value);
    const speed = Math.abs(i.speed || 1);
    const moments = still ? [null] : [0.15, 0.5, 0.85].map((p) => ((i.in + p * i.duration) * speed) / fps);
    known.set(key, pictures(ffmpeg, file, moments));
  }
  return known.get(key).then((px) => {
    if (px.length) return px;
    known.delete(key);
    throw new KdenliveError('refused', `The picture of ${i.name} cannot be read.`);
  });
}

const word = (x, more, less) => (Math.abs(x) < 0.02 ? '' : `${more && x > 0 ? more : less} by ${Math.round(Math.abs(x) * 100)}`);
/** What a balance does to the middle of a clip's picture, in words (parts of 100). */
export function inWords(is, { grade, sure }, chosen) {
  const m = PARTS.indexOf(0.5);
  const was = [is.r[m], is.g[m], is.b[m]];
  const by = was.map((x, c) => graded(x, grade[c]) - x);
  const y = luma(...by);
  const lean = ['red', 'green', 'blue'].map((n, c) => word(by[c] - y, `more ${n}`, `less ${n}`));
  return `${[word(y, 'brighter', 'darker'), ...lean].filter(Boolean).join(', ') || 'hardly changed'}${!chosen && sure < 0.7 ? ` (it seems to show something else, so only ${Math.round(sure * 100)}% of the way; strength:1 goes all the way)` : ''}`;
}
