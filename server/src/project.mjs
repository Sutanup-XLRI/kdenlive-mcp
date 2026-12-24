// What is in the open project, read live and printed briefly.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, KdenliveError } from './bridge.mjs';
import { attrs, unescape } from './effects.mjs';
import { fmt, toFrames } from './time.mjs';

const ROLES = ['item', 'name', 'binId', 'start', 'duration', 'in', 'out', 'audio', 'trackTag', 'grouped', 'disabled', 'locked', 'effectNames', 'speed', 'fadeIn', 'fadeOut', 'mixDuration', 'clipState', 'clipStatus'];
// A copy of the project exactly as it is on screen; the open document and its file stay untouched.
// Each copy has a temporary folder to itself, which `drop` removes (the bridge tidies up any left over).
export const snapshot = (c, options = {}) => c.request('snapshot', options, 60000);
export const drop = (file) => /^(live|keep)-/.test(path.basename(path.dirname(file))) && fs.rmSync(path.dirname(file), { recursive: true, force: true });

export function readSnapshot(xml) {
  const p = attrs(xml.match(/<profile\b([^>]*)\/?>/)?.[1] || '');
  const fps = +p.frame_rate_num / +p.frame_rate_den;
  const bin = new Map();
  // A clip is in the file several times: once for the bin, and again for tracks and speeds it is used in.
  const own = new Set([...(xml.match(/<playlist\b[^>]*\bid="main_bin"[\s\S]*?<\/playlist>/)?.[0] ?? '').matchAll(/<entry\b[^>]*\bproducer="([^"]+)"/g)].map((m) => m[1]));
  for (const m of xml.matchAll(/<(producer|chain|tractor)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const props = Object.fromEntries([...m[3].matchAll(/<property name="([^"]+)">([^<]*)<\/property>/g)].map((x) => [x[1], unescape(x[2])]));
    const id = props['kdenlive:id'];
    const a = attrs(m[2]);
    if (!id || (bin.has(id) && !own.has(a.id))) continue;
    // While Kdenlive works with a light copy of a film, the film itself is still what is meant.
    if (props['kdenlive:originalurl'] && props.resource === props['kdenlive:proxy']) props.resource = props['kdenlive:originalurl'];
    const length = Number.isFinite(+props.length) ? +props.length : clock(props['kdenlive:duration'] || props.length || a.out, fps);
    const service = props.mlt_service || '';
    const stream = (k) => props[k] !== undefined && +props[k] >= 0;
    const kind = m[1] === 'tractor' ? 'sequence' : service.startsWith('avformat') ? (stream('video_index') ? (stream('audio_index') ? 'video+audio' : 'video') : 'audio') : service === 'kdenlivetitle' ? 'title' : /qimage|pixbuf/.test(service) ? 'image' : service.split('-')[0] || 'clip';
    bin.set(id, { id, name: props['kdenlive:clipname'] || path.basename((props.resource || id).replace(/\\/g, '/')), kind, length, file: props.resource || '', sound: soundStreams(props, kind) });
  }
  return { fps, W: +p.width, H: +p.height, bin: [...bin.values()].sort((a, b) => a.id - b.id) };
}

// The numbers of the sound streams Kdenlive uses from a file.
function soundStreams(props, kind) {
  if (kind === 'sequence') return [0];
  if (!kind.endsWith('audio')) return [];
  const active = props['kdenlive:active_streams'];
  if (active) return active.split(';').map(Number).filter((n) => n >= 0);
  const all = Object.keys(props).filter((k) => /^meta\.media\.\d+\.stream\.type$/.test(k) && props[k] === 'audio');
  return all.length ? all.map((k) => +k.split('.')[2]) : [+props.audio_index];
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
    drop(file);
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
  const alike = (i) => `${i.binId} ${i.start} ${i.duration}`;
  const free = new Map();
  for (const a of audio.flatMap((t) => t.items)) if (a.grouped) free.set(alike(a), [...(free.get(alike(a)) ?? []), a]);
  for (const v of video.flatMap((t) => t.items)) {
    const a = v.grouped && v.binId ? free.get(alike(v))?.shift() : undefined;
    if (!a) continue;
    v.partner = a;
    a.partner = v;
  }
  return { tracks: all, items };
}

// The clips the user has selected; a picture and its own sound count as one.
export const selected = (tl, here) => {
  const ids = new Set(here.selection);
  return tl.items.filter((i) => ids.has(i.id) && !(i.audioTrack && i.partner && ids.has(i.partner.id)));
};

// Lets a request say "playhead" for a time and "selected" for a clip.
export async function resolveHere(c, args) {
  if (!/playhead|"selected"/.test(JSON.stringify(args))) return args;
  const here = await c.request('here');
  const picked = selected(await readTimeline(c), here).map((i) => i.id);
  const walk = (v, key) => {
    if (Array.isArray(v)) return v.flatMap((x) => (key === 'clip' && x === 'selected' ? walk(x, key) : [walk(x, key)]));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    if (typeof v !== 'string' || ['text', 'html', 'name', 'label', 'agent'].includes(key)) return v;
    if (key === 'clip' && v === 'selected') {
      if (!picked.length) throw new KdenliveError('refused', 'The user has no clip selected in the timeline.');
      return picked.length === 1 ? picked[0] : picked;
    }
    if (!/^(\w+@)?playhead$/.test(v)) return v;
    if (!Number.isFinite(here.playhead)) throw new KdenliveError('refused', 'Kdenlive does not say where the playhead is.');
    return v.replace('playhead', `=${here.playhead}f`);
  };
  return walk(args);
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

/** The open project in words. With `room` (characters), a long one is told around the playhead only. */
export async function describeProject(c, { from = 0, to = Infinity, bin = true, room = Infinity } = {}) {
  const p = bin ? await readProject(c) : await projectInfo(c);
  const { fps } = p;
  const [tl, here, guides] = [await readTimeline(c), await c.request('here'), await c.request('model', { object: 'guides', numbered: { text: 257, frame: 259 }, depth: 0 }).catch(() => [])];
  const show = (f) => fmt(f, fps);
  const end = Math.max(0, ...tl.items.map((i) => i.end));
  const picked = selected(tl, here);
  const marks = (guides || []).filter((g) => Number.isFinite(g.frame));
  const media = (p.bin || []).filter((b) => b.kind !== 'sequence');
  const some = (all, n, f, sep = ', ') => all.slice(0, n).map(f).join(sep) + (all.length > n ? `${sep}…${all.length - n} more` : '');
  const tell = (a, b, most) =>
    [
      `${projectName(c)}${c.info.modified ? ' (unsaved changes)' : ''}: ${p.W}x${p.H}, ${+fps.toFixed(3)} fps, length ${show(end)}`,
      describeTimeline(tl, fps, { from: a, to: b }),
      marks.length ? `Markers: ${some(marks, most, (g) => `${show(g.frame)} "${g.text}"`)}` : '',
      bin ? `Bin:${media.length ? '\n' + some(media, most * 2, (b) => describeBin([b], fps), '\n') : ' empty'}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  let project = tell(from, to, 60);
  for (let reach = 180; project.length > room && reach > 5; reach /= 2) {
    const near = [Math.max(0, here.playhead - reach * fps), here.playhead + reach * fps];
    project = `${tell(...near, 20)}\n(Only ${show(near[0])}–${show(Math.min(end, near[1]))} is listed here; timeline shows the rest.)`;
  }
  return {
    here: `The user's playhead is at ${show(here.playhead ?? 0)}, selected: ${picked.length ? some(picked, 20, (i) => `#${i.id} ${i.name}`) : 'nothing'}, in/out zone ${show(here.zone[0])}–${show(here.zone[1])}`,
    project,
    picked: picked.map((i) => i.id),
    playhead: here.playhead ?? 0,
    fps,
  };
}

export const projectName = (c) => (c.info.window || '').split(/\s*\[\*\]|\s+\/\s/)[0].trim() || 'Untitled';

/** One safety copy of the project before Claude first touches it in a session. Answers its name once. */
const copies = new Map();
export async function backupOnce(c) {
  const key = `${c.info.pid} ${projectName(c)}`;
  // Helpers may start at the same moment. They all wait for the one copy.
  if (copies.has(key)) return copies.get(key).then(() => null);
  const copy = backup(c);
  copies.set(key, copy);
  copy.catch(() => copies.delete(key));
  return copy;
}

async function backup(c) {
  const dir = path.join(HOME, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const file = path.join(dir, `${projectName(c).replace(/\.kdenlive$/i, '').replace(/[^\p{L}\p{M}\p{N} _.-]/gu, '_')}-${stamp}.kdenlive`);
  try {
    await snapshot(c, { to: file });
  } catch (e) {
    if (!fs.existsSync(file)) throw e; // else the server of another chat has made it in this very second
  }
  const old = fs.readdirSync(dir).filter((f) => f.endsWith('.kdenlive')).map((f) => path.join(dir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  for (const f of old.slice(50)) fs.rmSync(f, { force: true });
  return file;
}

// Kdenlive's own settings file, as text. Two places, because it is another one on Windows.
function* settings() {
  for (const rc of [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'kdenliverc'), process.env.HOME && path.join(process.env.HOME, '.config', 'kdenliverc')]) {
    try {
      yield fs.readFileSync(rc, 'utf8');
    } catch {
      /* no such file */
    }
  }
}

/** The format Kdenlive gives new projects, by its own name, if the user has chosen one. */
export function usualFormat() {
  for (const rc of settings()) {
    const name = rc.match(/^default_profile=(.+)$/m)?.[1].trim();
    if (name) return path.basename(name.replace(/\\/g, '/')).replace(/_/g, ' ');
  }
  return '';
}

// The folder the project is saved in, if Kdenlive's list of recent files gives it away.
export function projectFolder(c) {
  const name = projectName(c);
  for (const rc of settings()) {
    const section = rc.split(/^\[Recent Files\]\s*$/m)[1]?.split(/^\[/m)[0] || '';
    const files = [...section.matchAll(/^File(\d+)(?:\[\$e\])?=(.+)$/gm)].sort((a, b) => b[1] - a[1]).map((m) => m[2].trim().replace(/^file:\/+(?=[A-Za-z]:)/, '').replace(/\$HOME/g, process.env.USERPROFILE || process.env.HOME || ''));
    const hit = files.find((f) => path.basename(f.replace(/\\/g, '/')) === name && fs.existsSync(f));
    if (hit) return path.dirname(hit);
  }
  return null;
}
