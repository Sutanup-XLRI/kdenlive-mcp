// What there is to hear, measured from the clips' own sound with the ffmpeg that ships with
// Kdenlive: where somebody talks and where it is quiet, how loud it is, and the beat of music.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { KdenliveError } from './bridge.mjs';
import { tool } from './launch.mjs';
import { projectInfo, readProject, readTimeline } from './project.mjs';
import { fmt, toFrames } from './time.mjs';

const refuse = (m) => {
  throw new KdenliveError('refused', m);
};
const STEP = 100; // loudness is measured this often per second
const BLOCK = 300; // seconds that are read, and remembered, in one go

/** The sound of a file as numbers, mono. */
function samples(ffmpeg, file, from, length, rate, filter) {
  const args = ['-v', 'error', '-ss', String(from), '-t', String(length), '-i', file, '-map', '0:a:0', '-ac', '1', ...(filter ? ['-af', filter] : []), '-ar', String(rate), '-f', 's16le', '-'];
  return new Promise((done, fail) => {
    execFile(ffmpeg, args, { encoding: 'buffer', maxBuffer: 1 << 28, timeout: 120000, windowsHide: true }, (e, out) => {
      if (e && !out?.length) fail(new KdenliveError('refused', `The sound of ${file} cannot be read.`));
      else done(new Int16Array(out.buffer, out.byteOffset, out.length >> 1));
    });
  });
}

/** Loudness in dB, STEP times a second. */
export function loudness(pcm, rate) {
  const hop = rate / STEP;
  const out = new Float32Array(Math.floor(pcm.length / hop));
  for (let n = 0; n < out.length; n++) {
    let sum = 0;
    for (let i = n * hop; i < (n + 1) * hop; i++) sum += pcm[i] * pcm[i];
    out[n] = 10 * Math.log10(sum / hop / 32768 ** 2 + 1e-9);
  }
  return out;
}

/** The level that divides talking from the quiet between it, or null for a sound that never stops. */
export function divide(levels) {
  const all = Float32Array.from(levels).filter((x) => x > -89).sort();
  if (all.length < STEP / 2) return null;
  const at = (p) => all[Math.floor(p * (all.length - 1))];
  const [quiet, loud] = [at(0.05), at(0.95)];
  // Cleaned recordings have no noise at all between the words.
  const cleaned = levels.length - all.length > 0.03 * levels.length;
  return { quiet, loud, limit: loud - quiet >= 12 ? Math.max(quiet + 6, loud - 26) : cleaned ? loud - 26 : null };
}

/** Where there is sound, as [from, to] in steps: words with a little air around them. */
export function sounds(levels, limit) {
  const found = [];
  for (let n = 0; n < levels.length; n++) {
    if (levels[n] < limit) continue;
    const last = found.at(-1);
    if (last && n - last[1] <= 12) last[1] = n + 1;
    else found.push([n, n + 1]);
  }
  const air = [];
  for (const [a, b] of found.filter(([a, b]) => b - a >= 5)) {
    // A word ends more softly than it begins.
    const [from, to] = [Math.max(0, a - 6), Math.min(levels.length, b + 12)];
    if (air.length && from <= air.at(-1)[1]) air.at(-1)[1] = to;
    else air.push([from, to]);
  }
  return air;
}

const measured = new Map();
async function block(ffmpeg, file, n) {
  const key = `${file}|${fs.statSync(file).mtimeMs}|${n}`;
  if (!measured.has(key)) {
    if (measured.size > 200) measured.delete(measured.keys().next().value);
    // Rumble below a voice and hiss above it say nothing about who is talking.
    const work = samples(ffmpeg, file, n * BLOCK, BLOCK, 16000, 'highpass=f=100,lowpass=f=6000').then((pcm) => loudness(pcm, 16000));
    measured.set(key, work);
    work.catch(() => measured.delete(key));
  }
  return measured.get(key);
}

const second = (i, frame, fps) => ((i.in + frame - i.start) * Math.abs(i.speed || 1)) / fps; // in the clip's file

/** One clip of the timeline: its loudness while it plays, and where that divides. */
async function hear(ffmpeg, i, file, fps) {
  const [a, b] = [second(i, i.start, fps), second(i, i.end, fps)];
  const blocks = await Promise.all(Array.from({ length: Math.floor(Math.max(a, b - 1e-6) / BLOCK) - Math.floor(a / BLOCK) + 1 }, (_, n) => block(ffmpeg, file, Math.floor(a / BLOCK) + n)));
  const first = Math.floor(a / BLOCK) * BLOCK;
  const all = new Float32Array(blocks.reduce((n, x) => n + x.length, 0));
  blocks.reduce((at, x) => (all.set(x, at), at + x.length), 0);
  const levels = Float32Array.from({ length: Math.ceil(((i.end - i.start) / fps) * STEP) }, (_, n) => all[Math.floor((second(i, i.start + (n / STEP) * fps, fps) - first) * STEP)] ?? -90);
  return { levels, ...(divide(all) ?? { limit: null }) };
}

/** Where there is something to hear on some tracks, and where not, in frames: {clips, sounds, pauses}. */
export async function voices(c, { tl, bin, tracks, from = 0, to = Infinity, fps }) {
  const ffmpeg = tool(c.inst, 'ffmpeg');
  const files = new Map(bin.map((b) => [String(b.id), b.file]));
  const clips = [];
  await Promise.all(
    tl.tracks.filter((t) => tracks.includes(t.id)).flatMap((t) => t.items).map(async (i) => {
      const file = files.get(String(i.binId));
      if (i.end <= from || i.start >= to || i.disabled || i.speed < 0 || !file || !fs.existsSync(file)) return;
      const h = await hear(ffmpeg, i, file, fps);
      const frame = (n) => Math.round(i.start + (n / STEP) * fps);
      const all = h.limit === null ? [[0, h.levels.length]] : sounds(h.levels, h.limit);
      clips.push({ i, ...h, sounds: all.map(([a, b]) => [Math.max(from, frame(a)), Math.min(to, i.end, frame(b))]).filter(([a, b]) => b > a) });
    }),
  );
  clips.sort((a, b) => a.i.start - b.i.start);
  const all = [];
  for (const [a, b] of clips.flatMap((x) => x.sounds).sort((x, y) => x[0] - y[0])) {
    if (all.length && a <= all.at(-1)[1]) all.at(-1)[1] = Math.max(b, all.at(-1)[1]);
    else all.push([a, b]);
  }
  // A pause is quiet inside a clip. Where these tracks have nothing, something else is going on.
  const pauses = [];
  for (const { i } of clips) {
    let at = Math.max(from, i.start);
    for (const [a, b] of [...all.filter(([a, b]) => b > i.start && a < i.end), [Math.min(to, i.end), Infinity]]) {
      if (a > at) pauses.push([at, Math.min(a, i.end)]);
      at = Math.max(at, b);
    }
  }
  const joined = [];
  for (const [a, b] of pauses) {
    if (joined.length && a <= joined.at(-1)[1]) joined.at(-1)[1] = Math.max(b, joined.at(-1)[1]);
    else joined.push([a, b]);
  }
  return { clips, sounds: all, pauses: joined };
}

// ---- music

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j], im[i], im[j]] = [re[j], re[i], im[j], im[i]];
  }
  for (let size = 2; size <= n; size <<= 1) {
    const w = (-2 * Math.PI) / size;
    for (let k = 0; k < size / 2; k++) {
      const [c, s] = [Math.cos(w * k), Math.sin(w * k)];
      for (let a = k; a < n; a += size) {
        const b = a + size / 2;
        const [x, y] = [re[b] * c - im[b] * s, re[b] * s + im[b] * c];
        re[b] = re[a] - x;
        im[b] = im[a] - y;
        re[a] += x;
        im[a] += y;
      }
    }
  }
}

const RATE = 12800; // so that 128 samples are one step
/** How much starts to sound, STEP times a second. */
function onsets(pcm) {
  const size = 512;
  const edges = Array.from({ length: 25 }, (_, b) => Math.round(2 * 2 ** ((b * Math.log2(120)) / 24)));
  const shape = Float32Array.from({ length: size }, (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size)) / 32768);
  const [re, im] = [new Float32Array(size), new Float32Array(size)];
  let last = new Float32Array(24);
  const flux = new Float32Array(Math.max(0, Math.floor((pcm.length - size) / 128)));
  for (let n = 0; n < flux.length; n++) {
    for (let i = 0; i < size; i++) re[i] = pcm[n * 128 + i] * shape[i];
    im.fill(0);
    fft(re, im);
    const now = new Float32Array(24);
    for (let b = 0; b < 24; b++) {
      let e = 0;
      for (let k = edges[b]; k < Math.max(edges[b] + 1, edges[b + 1]); k++) e += re[k] ** 2 + im[k] ** 2;
      now[b] = Math.log1p(1000 * e);
      if (n) flux[n] += Math.max(0, now[b] - last[b]);
    }
    last = now;
  }
  // Against what is usual around it, so that a loud passage does not hide the beat of a soft one.
  const out = new Float32Array(flux.length);
  const reach = 40;
  let sum = 0;
  for (let n = 0; n < Math.min(reach, flux.length); n++) sum += flux[n];
  for (let n = 0; n < flux.length; n++) {
    if (n + reach < flux.length) sum += flux[n + reach];
    if (n > reach) sum -= flux[n - reach - 1];
    out[n] = Math.max(0, flux[n] - sum / (2 * reach + 1));
  }
  const spread = Math.sqrt(out.reduce((s, x) => s + x * x, 0) / (out.length || 1));
  return spread < 0.1 ? new Float32Array(0) : out.map((x) => x / spread); // a steady tone never starts
}

/** The beat of music (after Ellis 2007): {beats, hits} in seconds and `pace` per minute, or null if it has none. */
export function beat(pcm) {
  const o = onsets(pcm);
  if (o.length < 4 * STEP) return null;
  // The distance at which the starts of sounds repeat, over and over, near the pace people tap to.
  const soft = o.map((x, n) => (2 * x + (o[n - 1] ?? 0) + (o[n + 1] ?? 0)) / 4);
  const alike = Float32Array.from({ length: 482 }, (_, lag) => {
    let s = 0;
    for (let n = lag; n < soft.length; n++) s += soft[n] * soft[n - lag];
    return s / (soft.length - lag || 1);
  });
  const usual = alike.slice(28).reduce((s, x) => s + x, 0) / (alike.length - 28);
  const between = (x) => alike[Math.floor(x)] + (alike[Math.floor(x) + 1] - alike[Math.floor(x)]) * (x % 1);
  let period = 0;
  let most = 0;
  for (let p = 30; p <= 120; p += 0.1) {
    const again = (between(p) + between(2 * p) + between(3 * p) + between(4 * p)) / 4;
    const w = again * Math.exp(-0.5 * (Math.log2(p / 50) / 0.9) ** 2);
    if (w > most && again > 1.3 * usual) [period, most] = [p, w];
  }
  if (!period) return null;
  // The best row of beats: on strong starts, evenly apart.
  const score = new Float32Array(o.length);
  const from = new Int32Array(o.length).fill(-1);
  for (let n = 0; n < o.length; n++) {
    let top = 0;
    for (let p = Math.max(0, Math.round(n - 2 * period)); p <= n - period / 2; p++) {
      const s = score[p] - 100 * Math.log((n - p) / period) ** 2;
      if (s > top) [top, from[n]] = [s, p];
    }
    score[n] = o[n] + top;
  }
  let at = o.length - 1;
  for (let n = Math.max(0, Math.floor(o.length - period)); n < o.length; n++) if (score[n] > score[at]) at = n;
  const beats = [];
  for (; at >= 0; at = from[at]) beats.unshift(at);
  const late = 3; // a start is seen as soon as it comes into the window
  const hits = [...o.keys()].filter((n) => o[n] > 3 && o[n] >= Math.max(...o.slice(Math.max(0, n - 100), n + 100))).sort((a, b) => o[b] - o[a]).slice(0, 10).sort((a, b) => a - b);
  return { pace: (60 * STEP) / period, beats: beats.map((n) => (n + late) / STEP), hits: hits.map((n) => (n + late) / STEP) };
}

/** The beat of one clip, in frames of the timeline. */
async function rhythm(c, i, file, fps) {
  const [a, b] = [second(i, i.start, fps), Math.min(second(i, i.end, fps), second(i, i.start, fps) + 900)];
  const r = beat(await samples(tool(c.inst, 'ffmpeg'), file, a, b - a, RATE));
  const speed = Math.abs(i.speed || 1);
  const frame = (s) => Math.round(i.start + (s / speed) * fps);
  return r && { pace: r.pace * speed, beats: r.beats.map(frame).filter((f) => f < i.end), hits: r.hits.map(frame).filter((f) => f < i.end) };
}

// ---- in words

/** The answer to `listen`. */
export async function listen(c, a, point) {
  const { fps } = await projectInfo(c);
  const tl = await readTimeline(c);
  const { bin } = await readProject(c);
  const show = (f) => fmt(f, fps);
  const from = a.from === undefined ? 0 : toFrames(a.from, fps);
  const to = a.to === undefined ? Infinity : toFrames(a.to, fps);
  const wanted = a.track === undefined ? undefined : [a.track].flat().map((x) => tl.tracks.find((t) => t.audio && [t.tag, t.name].some((n) => n?.toLowerCase() === String(x).toLowerCase()))?.id ?? refuse(`There is no audio track "${x}". Audio tracks: ${tl.tracks.filter((t) => t.audio).map((t) => t.tag).join(', ')}.`));
  const least = Math.round((a.pause ?? 0.5) * fps);
  const end = Math.max(from, ...tl.items.map((i) => i.end));
  const out = [];
  for (const t of tl.tracks.filter((x) => x.audio && (wanted ? wanted.includes(x.id) : x.items.some((i) => i.end > from && i.start < to)))) {
    point({ track: t.id, from, to: Math.min(to, end) });
    const { clips, pauses } = await voices(c, { tl, bin, tracks: [t.id], from, to, fps });
    if (!clips.length) {
      out.push(`${t.tag}: nothing to hear.`);
      continue;
    }
    const names = clips.slice(0, 8).map((x) => `#${x.i.id} ${x.i.name} ${show(x.i.start)}–${show(x.i.end)}: ${x.loud === undefined ? 'silent' : `${Math.round(x.loud)} dB${x.limit === null ? ', never quiet' : `, quiet ${Math.round(x.quiet)} dB`}`}`);
    out.push(`${t.tag}${t.off ? ' (muted)' : ''}: ${names.join('; ')}${clips.length > 8 ? `; …${clips.length - 8} more` : ''}`);
    const long = pauses.filter(([x, y]) => y - x >= least);
    if (clips.some((x) => x.limit !== null)) {
      const sum = long.reduce((s, [x, y]) => s + y - x, 0);
      out.push(long.length ? `  pauses: ${long.slice(0, 80).map(([x, y]) => `${show(x)}–${show(y)}`).join(', ')}${long.length > 80 ? ` …${long.length - 80} more` : ''} (${long.length}, together ${(sum / fps).toFixed(1)} s)` : '  no pauses');
    }
    if (a.beats) {
      for (const { i } of clips.slice(0, 4)) {
        const r = await rhythm(c, i, bin.find((b) => String(b.id) === String(i.binId)).file, fps);
        const near = (l) => l.filter((f) => f >= from && f < to);
        out.push(r ? `  beat of ${i.name}: ${r.pace.toFixed(1)} per minute: ${near(r.beats).slice(0, 160).map(show).join(', ')}\n  strongest hits: ${near(r.hits).map(show).join(', ')}` : `  ${i.name} has no clear beat`);
      }
    }
  }
  return out.length ? `Sound as recorded, before volume and effects.\n${out.join('\n')}` : 'There is no sound in that part of the timeline.';
}
