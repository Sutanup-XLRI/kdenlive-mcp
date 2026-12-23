// What is in the open project, read live and printed briefly.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, KdenliveError } from './bridge.mjs';
import { attrs, unescape } from './effects.mjs';
import { scratch } from './launch.mjs';
import { fmt, toFrames } from './time.mjs';

const ROLES = ['item', 'name', 'binId', 'start', 'duration', 'in', 'out', 'audio', 'trackTag', 'grouped', 'disabled', 'locked', 'effectNames', 'speed', 'fadeIn', 'fadeOut', 'mixDuration', 'clipState', 'clipStatus'];
let counter = 0;

// A copy of the project exactly as it is on screen; the open document and its file stay untouched.
export async function snapshot(c, file = scratch(`live-${process.pid}-${++counter}.kdenlive`)) {
  const ok = await c.request('call', { object: 'projectmanager', name: 'saveFileAs', args: [file, true, true] }, 60000);
  if (!ok || !fs.existsSync(file)) throw new KdenliveError('no_snapshot', 'Kdenlive could not write a copy of the project.');
  return file;
}

export function readSnapshot(xml) {
  const p = attrs(xml.match(/<profile\b([^>]*)\/?>/)?.[1] || '');
  const fps = +p.frame_rate_num / +p.frame_rate_den;
  const bin = new Map();
  for (const m of xml.matchAll(/<(producer|chain|tractor)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const props = Object.fromEntries([...m[3].matchAll(/<property name="([^"]+)">([^<]*)<\/property>/g)].map((x) => [x[1], unescape(x[2])]));
    const id = props['kdenlive:id'];
    if (!id || bin.has(id)) continue;
    const a = attrs(m[2]);
    const length = Number.isFinite(+props.length) ? +props.length : clock(props['kdenlive:duration'] || props.length || a.out, fps);
    const service = props.mlt_service || '';
    const stream = (k) => props[k] !== undefined && +props[k] >= 0;
    const kind = m[1] === 'tractor' ? 'sequence' : service.startsWith('avformat') ? (stream('video_index') ? (stream('audio_index') ? 'video+audio' : 'video') : 'audio') : service === 'kdenlivetitle' ? 'title' : /qimage|pixbuf/.test(service) ? 'image' : service.split('-')[0] || 'clip';
    bin.set(id, { id, name: props['kdenlive:clipname'] || path.basename((props.resource || id).replace(/\\/g, '/')), kind, length, file: props.resource || '' });
  }
  return { fps, W: +p.width, H: +p.height, bin: [...bin.values()].sort((a, b) => a.id - b.id) };
}

const clock = (s, fps) => {
  if (!s) return 0;
  try {
    return toFrames(String(s).replace(',', '.').replace(/;(\d+)$/, ':$1'), fps);
  } catch {
    return 0;
  }
};

export async function readProject(c) {
  const file = await snapshot(c);
  try {
    return readSnapshot(fs.readFileSync(file, 'utf8'));
  } finally {
    fs.rmSync(file, { force: true });
  }
}

const cache = new Map();
export async function projectInfo(c) {
  // The window title names the project and its format, so it changes when either does.
  const key = `${c.info.pid} ${c.info.window}`;
  if (!cache.has(key)) {
    const { fps, W, H } = await readProject(c);
    cache.clear();
    cache.set(key, { fps, W, H });
  }
  return cache.get(key);
}

export async function readTimeline(c) {
  const rows = await c.request('model', { object: 'model', roles: ROLES, depth: 1 });
  const tracks = rows
    .map((t) => ({
      id: t.item,
      tag: t.trackTag,
      name: t.name || '',
      audio: !!t.audio,
      locked: !!t.locked,
      off: !!t.disabled,
      items: (t.children || []).map((i) => ({ ...i, id: i.item, disabled: i.clipState === 3, missing: i.clipStatus === 2, end: i.start + i.duration, track: t.item, tag: t.trackTag, audioTrack: !!t.audio })).sort((a, b) => a.start - b.start),
    }))
    .reverse();
  // Top to bottom as on screen: V2, V1, A1, A2.
  const video = tracks.filter((t) => !t.audio);
  const audio = tracks.filter((t) => t.audio);
  const all = [...video, ...audio];
  const items = all.flatMap((t) => t.items);
  for (const v of video.flatMap((t) => t.items)) {
    if (!v.grouped || !v.binId) continue;
    const a = audio.flatMap((t) => t.items).find((x) => !x.partner && x.grouped && x.binId === v.binId && x.start === v.start && x.duration === v.duration);
    if (a) {
      v.partner = a;
      a.partner = v;
    }
  }
  return { tracks: all, items };
}

export function describeItem(i, fps, { lane = false } = {}) {
  const bits = [`#${i.id}`, i.name, `${fmt(i.start, fps)}–${fmt(i.end, fps)}`];
  if (lane) bits.splice(1, 0, i.tag);
  if (i.in > 0) bits.push(`from ${fmt(Math.round(i.in * Math.abs(i.speed || 1)), fps)}`); // in the source's own time
  if (i.speed && Math.abs(i.speed - 1) > 1e-6) bits.push(`speed ${Math.round(i.speed * 100)}%`);
  if (i.fadeIn > 0) bits.push(`fade-in ${fmt(i.fadeIn, fps)}`);
  if (i.fadeOut > 0) bits.push(`fade-out ${fmt(i.fadeOut, fps)}`);
  if (i.mixDuration > 0) bits.push(`crossfade ${fmt(i.mixDuration, fps)}`);
  const fx = Array.isArray(i.effectNames) ? i.effectNames.join(', ') : i.effectNames;
  if (fx) bits.push(`[${fx}]`);
  if (i.partner && !i.audioTrack) bits.push(`+${i.partner.tag}#${i.partner.id}`);
  if (i.disabled) bits.push('(off)');
  if (i.missing) bits.push('(FILE MISSING)');
  return bits.join(' ');
}

export function describeTimeline(tl, fps, { from = 0, to = Infinity, limit = 160 } = {}) {
  const out = [];
  let shown = 0;
  let hidden = 0;
  for (const t of tl.tracks) {
    const flags = [t.locked && 'locked', t.off && (t.audio ? 'muted' : 'hidden')].filter(Boolean).join(', ');
    const items = t.items.filter((i) => i.end > from && i.start < to && !(i.partner && i.audioTrack && !i.effectNames?.length && i.fadeIn === i.partner.fadeIn && i.fadeOut === i.partner.fadeOut && i.disabled === i.partner.disabled));
    const visible = items.slice(0, Math.max(0, limit - shown));
    shown += visible.length;
    hidden += items.length - visible.length;
    out.push(`${t.tag}${t.name ? ` "${t.name}"` : ''}${flags ? ` (${flags})` : ''}:${visible.length ? '' : ' –'}`);
    for (const i of visible) out.push('  ' + describeItem(i, fps));
  }
  if (hidden) out.push(`…${hidden} more clips; ask for a from/to range.`);
  return out.join('\n');
}

export const describeBin = (bin, fps) => bin.map((b) => `  ${b.id}: ${b.name} (${b.kind}${b.length ? ', ' + fmt(b.length, fps) : ''})`).join('\n');

export const projectName = (c) => (c.info.window || '').split(/\s*\[\*\]|\s+\/\s/)[0].trim() || 'Untitled';

// One safety copy of the project before Claude first touches it in a session.
const saved = new Set();
export async function backupOnce(c) {
  const key = `${c.info.pid} ${projectName(c)}`;
  if (saved.has(key)) return null;
  const dir = path.join(HOME, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const file = path.join(dir, `${projectName(c).replace(/\.kdenlive$/i, '').replace(/[^\p{L}\p{M}\p{N} _.-]/gu, '_')}-${stamp}.kdenlive`);
  await snapshot(c, file);
  saved.add(key);
  const old = fs.readdirSync(dir).filter((f) => f.endsWith('.kdenlive')).map((f) => path.join(dir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  for (const f of old.slice(50)) fs.rmSync(f, { force: true });
  return file;
}

// The folder the project is saved in, if Kdenlive's list of recent files gives it away.
export function projectFolder(c) {
  const name = projectName(c);
  for (const rc of [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'kdenliverc'), process.env.HOME && path.join(process.env.HOME, '.config', 'kdenliverc')]) {
    try {
      const section = fs.readFileSync(rc, 'utf8').split(/^\[Recent Files\]\s*$/m)[1]?.split(/^\[/m)[0] || '';
      const files = [...section.matchAll(/^File(\d+)(?:\[\$e\])?=(.+)$/gm)].sort((a, b) => b[1] - a[1]).map((m) => m[2].trim().replace(/^file:\/+(?=[A-Za-z]:)/, '').replace(/\$HOME/g, process.env.USERPROFILE || process.env.HOME || ''));
      const hit = files.find((f) => path.basename(f.replace(/\\/g, '/')) === name && fs.existsSync(f));
      if (hit) return path.dirname(hit);
    } catch {
      /* no such file */
    }
  }
  return null;
}
