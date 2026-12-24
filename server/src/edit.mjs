// The edits. Each works on the live timeline, checks what Kdenlive really did, and raises if
// that is not what was asked; the caller then puts everything back.
import fs from 'node:fs';
import path from 'node:path';
import * as crew from './crew.mjs';
import { animate, easeCode, sameMotion } from './animate.mjs';
import { KdenliveError } from './bridge.mjs';
import { animated, isAnimated } from './catalog.mjs';
import { align, effectsOff, isKeyed, parseKeys, parseScene, writeKeys, writeScene } from './effects.mjs';
import { pickFont } from './fonts.mjs';
import { claim, withdraw } from './history.mjs';
import { tool } from './launch.mjs';
import { voices } from './listen.mjs';
import { freeName, mediaFolder } from './look.mjs';
import { balance, inWords, lookOf, lookOfClip } from './match.mjs';
import { describeItem, describeTimeline, drop, projectInfo, readProject, readTimeline, snapshot } from './project.mjs';
import { above } from './room.mjs';
import { current, happened, stand } from './shifts.mjs';
import { fmt, toFrames } from './time.mjs';
import { titleXml } from './title.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const refuse = (m) => {
  throw new KdenliveError('refused', m);
};
const list = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const samePath = (a, b) => path.normalize(a).replace(/\\/g, '/').toLowerCase() === path.normalize(b).replace(/\\/g, '/').toLowerCase();

export class Editor {
  constructor(c, info) {
    this.c = c;
    Object.assign(this, info);
    this.touched = new Set();
    this.lines = [];
    this.moved = []; // what this edit moves and cuts, for the others who are at work
    this.split = [];
    this.written = []; // the files of its titles
    this.steps = Symbol(); // its steps in the undo history belong together
  }

  static async on(c) {
    return new Editor(c, await projectInfo(c));
  }

  t = (v) => toFrames(v, this.fps);
  show = (f) => fmt(f, this.fps);

  async read() {
    this.tl = await readTimeline(this.c);
    return this.tl;
  }

  track(ref) {
    const s = String(ref);
    const known = this.tl.tracks.find((x) => s === `id:${x.id}`);
    if (known) return known;
    const t = this.tl.tracks.find((x) => x.tag?.toLowerCase() === s.toLowerCase()) || this.tl.tracks.find((x) => x.name && x.name.toLowerCase() === s.toLowerCase());
    if (!t) refuse(`There is no track "${ref}". Tracks: ${this.tl.tracks.map((x) => x.tag + (x.name ? ` "${x.name}"` : '')).join(', ')}.`);
    return t;
  }

  // A clip is named by id (8 or "#8") or by place ("V1@12.5"). "last" is the one placed most recently.
  clip(ref) {
    const s = String(ref).trim();
    if (s === 'last') {
      const i = this.tl.items.find((x) => x.id === this.last);
      return i || refuse('Nothing has been placed in this edit yet, so "last" means nothing.');
    }
    const at = s.match(/^([^@]+)@(.+)$/);
    if (at) {
      const t = this.track(at[1].trim());
      const f = this.t(at[2]);
      return t.items.find((i) => i.start <= f && f < i.end) || refuse(`There is no clip on ${t.tag} at ${this.show(f)}.`);
    }
    const id = parseInt(s.replace(/^#/, ''), 10);
    return this.tl.items.find((i) => i.id === id) || refuse(`There is no clip #${s.replace(/^#/, '')} in the timeline (ids change after cuts and undo; look again).`);
  }

  /** The same, without a word if there is none. */
  look(ref) {
    try {
      return this.clip(ref);
    } catch {
      return null;
    }
  }

  call(object, name, ...args) {
    return this.c.call(object, name, ...args);
  }

  note(line, ...ids) {
    this.lines.push(line);
    for (const i of ids) this.touched.add(i);
  }

  // --- media -----------------------------------------------------------------

  // Bring files into the bin and wait until Kdenlive has read them. Happens before the edit opens.
  async bring(files) {
    let { bin } = await readProject(this.c);
    const ids = {};
    for (const f of files) {
      const hit = bin.find((b) => b.file && samePath(b.file, f));
      if (hit) ids[f] = hit;
      else if (!path.isAbsolute(f) || !fs.existsSync(f)) refuse(`There is no file at ${f}. Give the full path.`);
    }
    const known = new Set(bin.map((b) => b.id));
    const coming = files.filter((f) => !ids[f]);
    for (const f of coming) await claim(this.c, this.steps, () => this.call('mainwindow', 'addProjectClip', f, '-1'));
    // The project can be read again once every clip is there, so what is missing then will not come.
    let until = 0;
    for (let n = 0; coming.some((f) => !ids[f]); n++) {
      if (n) await sleep(n < 10 ? 40 : 200);
      bin = (await readProject(this.c)).bin;
      until ||= Date.now() + 4000;
      const fresh = bin.filter((b) => !known.has(b.id) && b.length > 0);
      for (const f of coming) ids[f] ??= fresh.find((b) => (/\.kdenlivetitle$/i.test(f) ? b.kind === 'title' && b.name === path.basename(f) : samePath(b.file, f)));
      const missing = coming.filter((f) => !ids[f]);
      if (missing.length && Date.now() > until) refuse(`Kdenlive did not take in ${missing.map((f) => path.basename(f)).join(', ')}. It may not be able to read ${missing.length > 1 ? 'these files' : 'this file'}.`);
    }
    this.bin = bin;
    return ids;
  }

  async source(ref) {
    this.bin ??= (await readProject(this.c)).bin;
    const s = String(ref);
    const low = s.toLowerCase();
    const hits = [this.bin.filter((b) => b.id === s), this.bin.filter((b) => b.name.toLowerCase() === low || (b.file && samePath(b.file, s))), this.bin.filter((b) => b.name.toLowerCase().includes(low))].find((h) => h.length);
    if (!hits) refuse(`There is no clip "${ref}" in the project bin.`);
    if (hits.length > 1) refuse(`"${ref}" could be ${hits.slice(0, 6).map((b) => `${b.id}: ${b.name}`).join(', ')}. Use the number.`);
    return hits[0];
  }

  // Where a title goes if nobody says: above the footage, on the lowest track that is free there.
  over(o) {
    const from = o.at === 'end' ? Math.max(0, ...this.tl.items.map((i) => i.end)) : this.t(o.at ?? 0);
    return { from, track: above(this.tl, from, from + this.t(o.length ?? 4)) };
  }

  async upper(o) {
    if (!this.over(o).track) await addTrack(this, { kind: 'video' });
    const { from, track } = this.over(o);
    return track ? { ...o, at: `${from}f`, track: `id:${track.id}` } : refuse('There is no video track left for the title.');
  }

  // --- the operations --------------------------------------------------------

  async place(o) {
    const src = await this.source(o.clip);
    const t = this.track(o.track ?? (src.kind === 'audio' ? 'A1' : 'V1'));
    const from = o.in !== undefined ? this.t(o.in) : 0;
    const still = ['image', 'title', 'color', 'colour'].includes(src.kind) || !['video', 'audio', 'video+audio', 'sequence'].includes(src.kind);
    let len = o.length !== undefined ? this.t(o.length) : (o.out !== undefined ? this.t(o.out) : src.length) - from;
    if (!still && from + len > src.length) refuse(`${src.name} is only ${this.show(src.length)} long.`);
    if (len < 1) refuse('The clip would have no length.');
    const at = o.at === 'end' ? Math.max(0, ...t.items.map((i) => i.end)) : this.t(o.at ?? 0);
    if (o.room === 'push') await this.space(at, len, undefined);
    if (o.room === 'replace') await this.clear([t], at, at + len);
    const mode = o.only === 'video' ? 'V' : o.only === 'audio' || (t.audio && src.kind === 'video+audio') ? 'A' : '';
    const whole = still && len <= src.length;
    const spec = `${mode}${src.id}` + (still && !whole ? '' : `/${from}/${from + len - 1}`);
    // Before 26.04, Kdenlive adds the sound only for the clip that is selected in its bin.
    if (parseFloat(this.c.info.kdenlive) < 26 && !mode) await this.call('bin', 'setupTargets', src.kind.startsWith('video') || src.kind === 'sequence', Object.fromEntries(src.sound.map((n) => [n, ''])));
    const id = await this.call('timeline', 'insertClip', t.id, at, spec, true, true, false);
    if (!(id > -1)) {
      const there = this.tl.tracks.find((x) => x.id === t.id).items.filter((i) => i.start < at + len && i.end > at);
      refuse(`${src.name} does not fit on ${t.tag} at ${this.show(at)}` + (there.length ? `: ${there.map((i) => describeItem(i, this.fps)).join('; ')} is in the way. Use another track, or room:"push" or "replace".` : ' (is its track, or the matching audio track, locked or occupied?).'));
    }
    if (still && !whole) await this.call('model', 'requestItemResize', id, len, true, true, -1, true);
    await this.read();
    const i = this.clip(id);
    if (i.start !== at || i.duration !== len) refuse(`${src.name} would have landed at ${this.show(i.start)}–${this.show(i.end)} instead of ${this.show(at)}–${this.show(at + len)}; something is in the way on ${t.tag}.`);
    this.last = id;
    this.note(`placed ${describeItem(i, this.fps, { lane: true })}`, id);
  }

  async cutAt(f, tracks) {
    for (const t of tracks) {
      const now = this.tl.tracks.find((x) => x.id === t.id);
      const i = now.items.find((x) => x.start < f && f < x.end);
      if (!i || now.locked) continue;
      await this.call('timeline', 'requestClipCut', i.id, f);
      await this.read();
      const right = this.tl.tracks.find((x) => x.id === t.id).items.find((x) => x.start === f) ?? refuse(`Kdenlive would not cut ${i.name} at ${this.show(f)}.`);
      for (const [a, b] of [[i, right], [i.partner, right.partner]]) if (a && b && a.id !== b.id) this.split.push({ id: a.id, right: b.id });
    }
  }

  async cut(o) {
    const times = list(o.at);
    if (!times.length) refuse('cut needs "at".');
    for (const v of times) {
      const f = this.t(v);
      const tracks = o.clip !== undefined ? [this.tl.tracks.find((t) => t.id === this.clip(o.clip).track)] : o.track !== undefined ? list(o.track).map((x) => this.track(x)) : this.tl.tracks;
      const before = this.tl.items.length;
      await this.cutAt(f, tracks);
      if (this.tl.items.length === before) refuse(`There is nothing to cut at ${this.show(f)}.`);
      const right = this.tl.items.filter((i) => i.start === f);
      this.note(`cut at ${this.show(f)}: right-hand parts ${right.map((i) => `${i.tag}#${i.id}`).join(' ')}`, ...right.map((i) => i.id));
    }
  }

  // Move everything from a point on. No track means all of them, markers included, but not `still`.
  async shift(from, by, track, still = []) {
    if (!by) return;
    const tid = track ? track.id : -1;
    const later = this.tl.items.filter((i) => i.start >= from && (track ? i.track === track.id : !still.some((t) => t.id === i.track)));
    if (!later.length) return;
    const first = await this.call('timeline', 'requestSpacerStartOperation', tid, from);
    if (!(first > -1)) refuse(`Kdenlive could not pick up the clips after ${this.show(from)}.`);
    const pos = await this.call('model', 'getItemPosition', first);
    const ok = await this.call('timeline', 'requestSpacerEndOperation', first, pos, pos + by, tid, [], track ? -1 : from);
    if (!ok) refuse(`The clips after ${this.show(from)} cannot move by ${this.show(by)}; something is in the way or locked.`);
    const want = new Map(later.map((i) => [i.id, i.start + by]));
    const tracks = track ? [...new Set(later.flatMap((i) => [i.track, i.partner?.track ?? i.track]))] : this.tl.tracks.filter((t) => !t.locked).map((t) => t.id);
    const footage = this.tl.tracks.findLast((t) => !t.audio);
    this.moved.push({ from, by, tracks, film: tracks.includes(footage?.id) });
    await this.read();
    for (const i of this.tl.items) if (want.has(i.id) && i.start !== want.get(i.id)) refuse(`${i.name} on ${i.tag} did not move along; its track may be locked.`);
  }

  async space(at, len, track) {
    await this.cutAt(at, track ? [track] : this.tl.tracks);
    await this.shift(at, len, track);
  }

  async clear(tracks, from, to) {
    // The far cut first: what stands left of a cut keeps its number, so Kdenlive need not be asked in between.
    const cut = [];
    for (const f of [to, from]) {
      const there = this.tl.tracks.filter((t) => !t.locked && tracks.some((x) => x.id === t.id)).flatMap((t) => t.items).filter((i) => i.start < f && f < i.end);
      for (const i of there) {
        if (there.some((x) => x.partner === i && cut.some((c) => c.i === x && c.f === f))) continue; // its picture took it along
        await this.call('timeline', 'requestClipCut', i.id, f);
        cut.push({ i, f });
      }
    }
    if (cut.length) await this.read();
    const right = (i, f) => this.tl.tracks.find((t) => t.id === i.track).items.find((x) => x.start === f);
    for (const { i, f } of cut) if (!right(i, f)) refuse(`Kdenlive would not cut ${i.name} at ${this.show(f)}.`);
    for (const { i, f } of cut.reverse()) for (const x of [i, i.partner]) if (x) this.split.push({ id: x.id, right: right(x, f)?.id ?? x.id });
    for (;;) {
      const all = this.tl.tracks.filter((t) => !t.locked && tracks.some((x) => x.id === t.id)).flatMap((t) => t.items).filter((x) => x.start >= from && x.end <= to);
      const [i] = all;
      if (!i) return;
      if (!(await this.call('model', 'requestItemDeletion', i.id, true))) refuse(`Kdenlive would not delete ${i.name}.`);
      if (all.some((x) => x !== i && x !== i.partner)) {
        await this.read();
        continue;
      }
      const left = (x) => x !== i && x !== i.partner;
      for (const t of this.tl.tracks) t.items = t.items.filter(left);
      this.tl.items = this.tl.items.filter(left);
      return;
    }
  }

  async gap(o) {
    const at = this.t(o.at);
    const len = this.t(o.length);
    if (!(len > 0)) refuse('gap needs a length.');
    const track = o.track !== undefined ? this.track(o.track) : undefined;
    await this.space(at, len, track);
    this.note(`opened ${this.show(len)} at ${this.show(at)}${track ? ` on ${track.tag}` : ' on all tracks'}`);
  }

  async remove(o) {
    const from = this.t(o.from);
    const to = this.t(o.to);
    if (!(to > from)) refuse('remove needs from < to.');
    // Tracks that run on as they are, such as the music. Kdenlive leaves out the ones that are locked.
    const keep = list(o.keep).map((t) => this.track(t));
    const locked = this.tl.tracks.filter((t) => t.locked && !keep.includes(t) && t.items.some((i) => i.end > from));
    if (locked.length && o.close !== false) refuse(`${locked.map((t) => t.tag).join(', ')} is locked and would go out of sync. Unlock it first, or name it in keep to let it run on.`);
    const half = keep.flatMap((t) => t.items).find((i) => i.end > from && i.partner && !keep.some((t) => t.id === i.partner.track));
    if (half) refuse(`${half.tag} cannot stay as it is: ${half.name} there belongs to #${half.partner.id} on ${half.partner.tag}, which would move.`);
    const lock = async (on) => {
      for (const t of keep) if (!t.locked) await this.call('model', 'setTrackLockedState', t.id, on);
      if (keep.length) await this.read();
    };
    await lock(true);
    await this.clear(this.tl.tracks, from, to);
    if (o.close !== false) await this.shift(to, from - to, undefined, keep);
    await lock(false);
    if (!o.told) this.note(`removed ${this.show(from)}–${this.show(to)}${afterwards(o)}`);
  }

  // --- by ear ----------------------------------------------------------------

  /** The tracks an op has to listen to. */
  earsOn(o) {
    const ids = (tracks) => list(tracks).map((t) => this.track(t)).map((t) => (t.audio ? t.id : refuse(`${t.tag} has no sound; name the audio track.`)));
    if (o.do === 'duck') return ids(o.under);
    if (o.do !== 'remove' || !o.pauses) return [];
    const keep = list(o.keep).map((t) => this.track(t).id);
    return o.of !== undefined ? ids(o.of) : this.tl.tracks.filter((t) => t.audio && !t.off && !keep.includes(t.id)).map((t) => t.id);
  }

  async hear(o) {
    this.bin ??= (await readProject(this.c)).bin;
    return voices(this.c, { tl: this.tl, bin: this.bin, tracks: this.earsOn(o), from: o.from === undefined ? 0 : this.t(o.from), to: o.to === undefined ? Infinity : this.t(o.to), fps: this.fps });
  }

  /** An op that is several steps for the eye, as these steps. */
  async spread(o) {
    if (o.do === 'cut' && Array.isArray(o.at)) return o.at.length ? o.at.map((at) => ({ ...o, at })) : refuse('cut needs "at".');
    if (o.do !== 'remove' || !(o.ranges || o.pauses)) return null;
    let what = 'section';
    let ranges = [];
    if (o.ranges) ranges = o.ranges.map((r) => (Array.isArray(r) && r.length === 2 ? r.map(this.t) : refuse('ranges is a list of [from, to].')));
    else {
      what = 'pause';
      const leave = Math.round(this.t(o.leave ?? 0.2) / 2);
      const least = Math.max(2 * leave + 2, this.t(o.pauses === true ? 0.5 : o.pauses));
      const { clips, pauses } = await this.hear(o);
      const edges = new Set(clips.flatMap(({ i }) => [i.start, i.end]));
      // A little air stays between the words, but none where a clip begins or ends.
      ranges = pauses.filter(([a, b]) => b - a >= least).map(([a, b]) => [edges.has(a) ? a : a + leave, edges.has(b) ? b : b - leave]);
      if (!clips.length) refuse('There is no sound to listen to there.');
      if (!ranges.length) refuse(`There is no pause of ${this.show(least)} or more.${clips.some((x) => x.limit === null) ? ` ${clips.filter((x) => x.limit === null).map((x) => `${x.i.name} on ${x.i.tag}`).slice(0, 3).join(', ')} is never quiet: name the track with the voice in "of", and music that is to run on in "keep".` : ''}`);
    }
    ranges = ranges.sort((a, b) => a[0] - b[0]).reduce((all, [a, b]) => (all.length && a <= all.at(-1)[1] ? ((all.at(-1)[1] = Math.max(b, all.at(-1)[1])), all) : [...all, [a, b]]), []);
    if (!ranges.length || ranges.some(([a, b]) => b <= a)) refuse('remove needs from < to.');
    const sum = ranges.reduce((s, [a, b]) => s + b - a, 0);
    const many = ranges.length > 40;
    this.note(`took out ${ranges.length} ${what}${ranges.length > 1 ? 's' : ''}, ${(sum / this.fps).toFixed(1)} s together${afterwards(o)}: ${(many ? ranges.slice(0, 40) : ranges).map((r) => r.map(this.show).join('–')).join(', ')}${many ? ` …${ranges.length - 40} more` : ''} (times from before)`);
    // From left to right: what comes later is still in one piece then, and quick to move.
    let gone = 0;
    return ranges.map(([a, b]) => {
      const part = { do: 'remove', from: `=${a - gone}f`, to: `=${b - gone}f`, keep: o.keep, close: o.close, told: true };
      if (o.close !== false) gone += b - a;
      return part;
    });
  }

  // Music goes down while somebody talks and comes up again where nobody does for a while.
  async duck(o) {
    if (o.under === undefined) refuse('duck needs "under", the track with the voice.');
    if (o.clip === undefined && o.track === undefined) refuse('duck needs "clip" or "track", the music.');
    const music = o.clip !== undefined ? list(o.clip).map((r) => this.clip(r)).map((i) => (i.audioTrack ? i : i.partner) ?? refuse(`${i.name} has no sound in the timeline.`)) : list(o.track).flatMap((t) => this.track(t).items.filter((i) => i.audioTrack));
    if (!music.length) refuse('There is no music on that track.');
    const [by, fade, rest] = [-Math.abs(o.db ?? 12), Math.max(1, this.t(o.fade ?? 0.4)), this.t(1.5)];
    const { sounds } = await this.hear(o);
    const talk = [];
    for (const [a, b] of sounds) {
      if (talk.length && a - talk.at(-1)[1] < rest + 2 * fade) talk.at(-1)[1] = Math.max(b, talk.at(-1)[1]);
      else talk.push([a, b]);
    }
    for (const i of music) {
      const near = talk.filter(([a, b]) => a - fade < i.end && b + fade > i.start);
      if (!near.length) {
        this.note(`${i.tag}#${i.id} ${i.name}: nobody talks there, so it stays as it is`);
        continue;
      }
      const now = parseKeys((await this.stack(i)).scene.effects.find((e) => e.attrs.id === 'volume' && !e.off)?.props.level ?? '0');
      const level = Math.max(...now.map((k) => k.v[0]));
      const low = Math.round((level + by) * 10) / 10;
      const at = (f) => near.reduce((v, [a, b]) => Math.min(v, f <= a - fade || f >= b + fade ? level : f < a ? level + ((low - level) * (f - a + fade)) / fade : f > b ? low + ((level - low) * (f - b)) / fade : low), level);
      const turns = [i.start, ...near.flatMap(([a, b]) => [a - fade, a, b, b + fade]).filter((f) => f > i.start && f < i.end - 1), i.end - 1];
      await this.effect({ clip: i.id, id: 'volume', set: { level: [...new Set(turns)].map((f) => [`${f - i.start}f`, Math.round(at(f) * 10) / 10]) }, told: true });
      this.note(`${i.tag}#${i.id} ${i.name}: ${level} dB, and ${low} dB while somebody talks: ${near.map(([a, b]) => `${this.show(Math.max(a, i.start))}–${this.show(Math.min(b, i.end))}`).join(', ')}`, i.id);
    }
  }

  async delete(o) {
    const items = list(o.clip).map((r) => this.clip(r)).sort((a, b) => b.start - a.start);
    if (!items.length) refuse('delete needs "clip".');
    for (const i of items) {
      if (!this.tl.items.some((x) => x.id === i.id)) continue; // went together with its partner
      if (!(await this.call('model', 'requestItemDeletion', i.id, true))) refuse(`Kdenlive would not delete ${i.name}; its track may be locked.`);
      await this.read();
      if (this.tl.items.some((x) => x.id === i.id)) refuse(`${i.name} is still there.`);
      if (o.ripple) await this.shift(i.end, -i.duration, this.tl.tracks.find((t) => t.id === i.track));
      this.note(`deleted ${i.name} ${this.show(i.start)}–${this.show(i.end)} on ${i.tag}${o.ripple ? ', later clips moved up' : ''}`);
    }
  }

  async move(o) {
    const i = this.clip(o.clip);
    const t = o.track !== undefined ? this.track(o.track) : this.tl.tracks.find((x) => x.id === i.track);
    const at = o.at !== undefined ? this.t(o.at) : i.start + this.t(o.by ?? 0);
    const before = this.tl.items;
    const kind = (await this.call('model', 'isClip', i.id)) ? 'requestClipMove' : 'requestCompositionMove';
    const ok = kind === 'requestClipMove' ? await this.call('model', kind, i.id, t.id, at, true, true, true) : await this.call('model', kind, i.id, t.id, at, true, true);
    await this.read();
    const now = this.clip(i.id);
    // A cross-faded clip can be pushed over its neighbour, which only stretches the cross-fade.
    const mixes = (tl) => new Map(tl.map((x) => [x.id, x.mixDuration > 0 ? x.mixDuration : 0]));
    const was = mixes(before);
    const other = this.tl.items.find((x) => was.has(x.id) && was.get(x.id) !== mixes([x]).get(x.id));
    if (ok && other) refuse(`${i.name} is part of a cross-fade, which this move would change. Remove the cross-fade first (crossfade with length 0), or move both clips.`);
    if (!ok || now.start !== at || now.track !== t.id) refuse(`${i.name} cannot move to ${t.tag} ${this.show(at)}; there is a clip in the way or a track is locked.`);
    this.note(`moved ${describeItem(now, this.fps, { lane: true })}`, i.id);
  }

  async trim(o) {
    let i = this.clip(o.clip);
    const track = this.tl.tracks.find((x) => x.id === i.track);
    const size = async (len, right) => {
      const got = await this.call('model', 'requestItemResize', i.id, len, right, true, -1, false);
      await this.read();
      i = this.clip(i.id);
      if (got !== len || i.duration !== len) refuse(`${i.name} cannot be made ${this.show(len)} long there: it runs out of footage or meets another clip.`);
    };
    if (o.end !== undefined) {
      const was = i.end;
      const end = this.t(o.end);
      if (end <= i.start) refuse('The end would come before the start.');
      if (o.ripple && end > was) await this.shift(was, end - was, track);
      await size(end - i.start, true);
      if (o.ripple && end < was) await this.shift(was, end - was, track);
    }
    if (o.start !== undefined) {
      const was = i.start;
      const start = this.t(o.start);
      if (start >= i.end) refuse('The start would come after the end.');
      await size(i.end - start, false);
      if (o.ripple) await this.shift(start, was - start, track);
      i = this.clip(i.id);
    }
    this.note(`trimmed ${describeItem(i, this.fps, { lane: true })}`, i.id);
  }

  async slip(o) {
    const i = this.clip(o.clip);
    const by = this.t(o.by);
    await this.call('model', 'requestClipSlip', i.id, -by, true, false);
    await this.read();
    const now = this.clip(i.id);
    if (now.in !== i.in + by) refuse(`${i.name} does not have enough footage to slip by ${this.show(by)}.`);
    this.note(`slipped ${describeItem(now, this.fps, { lane: true })}`, i.id);
  }

  async speed(o) {
    const i = this.clip(o.clip);
    if (!(Math.abs(o.percent) >= 1)) refuse('speed needs a percent, e.g. 50 for half speed, -100 for reverse.');
    const ok = await this.call('model', 'requestClipTimeWarp', i.id, o.percent, o.keep_pitch !== false, true);
    await this.read();
    const now = this.clip(i.id);
    if (!ok || Math.abs(now.speed - o.percent / 100) > 1e-3) refuse(`${i.name} cannot run at ${o.percent}%: there is not enough room after it on ${i.tag}. Move the next clips first (gap).`);
    this.note(`speed ${describeItem(now, this.fps, { lane: true })}`, i.id);
  }

  async fade(o) {
    const i = this.clip(o.clip);
    const both = [i, ...(i.partner && o.only === undefined ? [i.partner] : [])];
    for (const x of both) {
      for (const [key, kind, role] of [['in', 'fadein', 'fadeIn'], ['out', 'fadeout', 'fadeOut']]) {
        if (o[key] === undefined) continue;
        const len = this.t(o[key]);
        if (len > x.duration) refuse(`The fade is longer than ${x.name}.`);
        const had = x[role] > 0 ? x[role] : 0;
        if (len !== had) await this.call('timeline', 'adjustFade', x.id, kind, len, had);
      }
    }
    await this.read();
    const now = this.clip(i.id);
    this.note(`faded ${describeItem(now, this.fps, { lane: true })}`, i.id);
  }

  async crossfade(o) {
    let i = this.clip(o.clip);
    const track = () => this.tl.tracks.find((x) => x.id === i.track);
    if (o.side === 'end') {
      const next = track().items.find((x) => x.start === i.end);
      i = next || refuse(`No clip touches the end of ${i.name}, so there is nothing to cross-fade to.`);
    }
    const len = this.t(o.length ?? 1);
    if (len < 1) {
      if (!(i.mixDuration > 0)) refuse(`There is no cross-fade at the start of ${i.name}.`);
      for (const x of [i, i.partner].filter((y) => y?.mixDuration > 0)) {
        await this.call('model', 'requestMixSelection', x.id);
        await this.call('timeline', 'deleteSelectedClips');
      }
      await this.read();
      if (this.clip(i.id).mixDuration > 0) refuse('Kdenlive did not remove the cross-fade.');
      return this.note(`removed the cross-fade before ${describeItem(this.clip(i.id), this.fps, { lane: true })}`, i.id);
    }
    if (!i.mixDuration && !track().items.some((x) => x.end === i.start)) refuse(`No clip touches the start of ${i.name}, so there is nothing to cross-fade from.`);
    if (!i.mixDuration) await this.call('timeline', 'mixClip', i.id, -1);
    await this.read();
    if (!(this.clip(i.id).mixDuration > 0)) refuse('Kdenlive could not cross-fade these clips: they need spare footage beyond the cut.');
    for (const x of [this.clip(i.id), ...(this.clip(i.id).partner ? [this.clip(i.id).partner] : [])]) if (x.mixDuration !== len) await this.call('timeline', 'resizeMix', x.id, len, 3, -1);
    await this.read();
    const now = this.clip(i.id);
    if (now.mixDuration !== len) refuse(`These clips only have footage for a cross-fade of ${this.show(now.mixDuration)}, not ${this.show(len)}.`);
    this.note(`cross-faded ${describeItem(now, this.fps, { lane: true })}`, i.id);
  }

  async enable(o) {
    for (const i of list(o.clip).map((r) => this.clip(r))) {
      if (!!i.disabled !== !o.on) {
        const before = await this.c.get('timeline', 'selection');
        await this.call('model', 'requestAddToSelection', i.id, true, i.audioTrack); // the sound half alone, or picture and sound
        await this.call('timeline', 'switchEnableState').catch((e) => {
          if (e.code !== 'no_method') throw e;
          return this.c.request('action', { name: o.on ? 'clip_enable_all' : 'clip_disable_all' }); // 26.12
        });
        await this.call('model', 'requestClearSelection');
        if (before.length) await this.call('timeline', 'selectItems(QList<int>)', before);
        await this.read();
        if (!!this.clip(i.id).disabled === !!o.on) refuse(`Kdenlive did not switch ${i.name} ${o.on ? 'on' : 'off'}.`);
      }
      this.note(`${i.name} on ${i.tag} is ${o.on ? 'on' : 'off'}`, i.id);
    }
  }

  async track_set(o) {
    const t = this.track(o.track);
    if (o.name !== undefined) await this.call('model', 'setTrackName', t.id, o.name);
    if (o.lock !== undefined) await this.call('model', 'setTrackLockedState', t.id, !!o.lock);
    if (o.off !== undefined && !!o.off !== t.off) await this.call('timeline', 'hideTrack', t.id, !o.off, false); // its flag says whether to show
    await this.read();
    const now = this.tl.tracks.find((x) => x.id === t.id);
    if ((o.off !== undefined && now.off !== !!o.off) || (o.lock !== undefined && now.locked !== !!o.lock)) refuse(`Kdenlive did not change ${t.tag}.`);
    this.note(`track ${now.tag}${now.name ? ` "${now.name}"` : ''}${now.locked ? ' locked' : ''}${now.off ? (now.audio ? ' muted' : ' hidden') : ''}`);
  }

  async marker(o) {
    const at = this.t(o.at);
    if (o.delete) {
      if (!(await this.call('guides', 'hasMarker', at))) refuse(`There is no marker at ${this.show(at)}.`);
      await this.call('timeline', 'switchGuide', at, true, false);
      if (await this.call('guides', 'hasMarker', at)) refuse(`The marker at ${this.show(at)} is still there.`);
      return this.note(`deleted the marker at ${this.show(at)}`);
    }
    const m = { pos: at, comment: o.text ?? 'Marker', type: o.category ?? 0, ...(o.length !== undefined ? { duration: this.t(o.length) } : {}) };
    if (!(await this.call('guides', 'importFromJson', JSON.stringify([m]), true, true))) refuse('Kdenlive refused the marker.');
    this.note(`marker "${m.comment}" at ${this.show(at)}`);
  }

  // --- effects and motion ----------------------------------------------------

  // A clip's effects, each with a dependable "off".
  async stack(i) {
    const xml = await this.c.request('clip_xml', { clip: i.id });
    const scene = parseScene(xml);
    let off = scene.effects.map((e) => e.props.disable === '1');
    if (scene.effects.some((e) => 'disable' in e.props && e.props.disable !== '1')) {
      const file = await snapshot(this.c);
      try {
        off = effectsOff(fs.readFileSync(file, 'utf8'), this.fps, { start: i.start, duration: i.duration, binId: i.binId, ids: scene.effects.map((e) => e.attrs.id) });
      } finally {
        drop(file);
      }
      if (!off) refuse(`Kdenlive does not say which effects of ${i.name} are switched on, so changing them could switch one back on. Ask the user to do this one.`);
    }
    scene.effects.forEach((e, n) => {
      e.off = off[n];
      delete e.props.disable;
    });
    return { xml, scene };
  }

  async change(i, f) {
    const { xml, scene } = await this.stack(i);
    const r = f(scene);
    for (const e of scene.effects) {
      if (e.off) e.props.disable = '1';
      // Kdenlive keeps its built-in effects when the others are taken off, and takes over what this one says.
      if (BUILTIN in e.props) e.props[BUILTIN] = '1';
      align(e.props, animated(this.c.inst.exe, e.attrs.id), scene.in, e.lead);
    }
    await this.c.request('effects', { item: i.id, xml: writeScene(xml, scene) });
    return { r, now: (await this.stack(i)).scene };
  }

  async motion(i, spec) {
    if (i.audioTrack) refuse(`${i.name} on ${i.tag} is sound; there is no picture to move.`);
    const own = (x) => x.attrs.id === 'qtblend' && !x.props['kdenlive:hiddenbuiltin'];
    const { r, now } = await this.change(i, (scene) => {
      let e = this.effectOf(scene, 'qtblend', own);
      if (!e) scene.effects.push((e = { attrs: { id: 'qtblend' }, props: { rotate_center: '1', distort: '0', compositing: '0' } }));
      let k;
      try {
        k = animate(e.props, { in: scene.in, length: i.duration, W: this.W, H: this.H, frames: this.t, asSeconds: (f) => f / this.fps }, spec);
      } catch (err) {
        refuse(err.message);
      }
      Object.assign(e, { off: false, lead: ['rect', 'rotation'] });
      e.props.rect = k.rect;
      e.props.rotation = k.rotation;
      return k;
    });
    const moves = now.effects.filter((x) => own(x) && !x.off);
    if (moves.length > 1 && moves.every((x) => BUILTIN in x.props)) refuse(`${i.name} (#${i.id}) carries more than one Transform effect of Kdenlive's own, and Kdenlive does not let go of them. Delete this clip and place it again from the bin, then animate that one.`);
    if (!moves.some((x) => sameMotion(x.props, r))) refuse(`Kdenlive did not take the keyframes on ${i.name}: it has ${moves.map((x) => x.props.rect).join(' and ') || 'none'}, and should have ${r.rect}.`);
    return r.count;
  }

  // The effect of that kind which is at work on a clip. If there is none, one that is switched off.
  effectOf(scene, id, fits = (x) => x.attrs.id === id) {
    const all = scene.effects.filter(fits);
    return all.find((x) => !x.off) || all.find((x) => !(BUILTIN in x.props)) || all[0];
  }

  async animate(o) {
    for (const ref of list(o.clip)) {
      const i = this.clip(ref);
      const n = await this.motion(i, o);
      this.note(`animated #${i.id} ${i.name}: ${n} Kdenlive keyframes`, i.id);
    }
  }

  async transform(o) {
    for (const ref of list(o.clip)) {
      const i = this.clip(ref);
      await this.motion(i, { rest: o });
      this.note(`positioned #${i.id} ${i.name}`, i.id);
    }
  }

  value(id, name, v, i, scene, now = '') {
    if (!isKeyed(v)) {
      const plain = typeof v === 'boolean' ? (v ? '1' : '0') : String(v);
      // Kdenlive ignores a bare number where it expects keyframes. More settings have them in newer versions.
      return (isAnimated(this.c.inst.exe, id, name) || /^\s*-?\d+[^\d=\s]?=/.test(now)) && !plain.includes('=') ? `${scene.in}=${plain}` : plain;
    }
    const keys = v.map(([t, x, ease]) => {
      const f = Math.min(i.duration - 1, Math.max(0, this.t(t)));
      try {
        return { f: scene.in + f, ease: easeCode(ease), v: String(x).trim().split(/\s+/).map(Number) };
      } catch (e) {
        return refuse(e.message);
      }
    });
    if (keys.some((k) => k.v.some(Number.isNaN))) refuse(`${name}: keyframe values have to be numbers.`);
    return writeKeys(keys.sort((a, b) => a.f - b.f));
  }

  // Kdenlive crashes when given an effect it does not have, so its own menu decides.
  async known(id) {
    this.effects ??= new Set((await this.c.request('actions')).map((a) => a.name).filter((n) => n.startsWith('effect_')).map((n) => n.slice(7)));
    if (!this.effects.has(id)) refuse(`Kdenlive has no effect "${id}". Search with kdenlive {do:"find", text:…}.`);
  }

  async effect(o) {
    if (!o.remove) await this.known(o.id);
    if (o.track !== undefined && o.clip === undefined) {
      const t = this.track(o.track);
      if (o.set || o.remove) refuse('On a whole track an effect can only be added with its standard settings here; the user can adjust it in Kdenlive.');
      if (!(await this.call('model', 'addTrackEffect', t.id, o.id))) refuse(`Kdenlive would not put ${o.id} on ${t.tag}.`);
      return this.note(`added ${o.id} to track ${t.tag}`);
    }
    for (const ref of list(o.clip)) {
      let i = this.clip(ref);
      const stackOf = async (x) => (await this.stack(x)).scene;
      // One of Kdenlive's own that is switched off is not there yet, for the user.
      const has = (s) => s.effects.some((e) => e.attrs.id === o.id && !(e.off && BUILTIN in e.props));
      const asleep = (s) => s.effects.some((e) => e.attrs.id === o.id);
      let stack = await stackOf(i);
      if (!has(stack) && i.partner) {
        // Sound effects belong on the sound half of a clip, picture effects on the picture half.
        const other = await stackOf(i.partner);
        if (has(other)) [i, stack] = [i.partner, other];
      }
      if (!has(stack)) {
        if (o.remove) refuse(`${i.name} has no effect "${o.id}". It has: ${stack.effects.map((e) => e.attrs.id).join(', ') || 'none'}.`);
        const added = async (x) => {
          if (asleep(await stackOf(x))) return !!(await this.change(x, (scene) => (this.effectOf(scene, o.id).off = false)));
          await this.call('model', 'addClipEffect', x.id, o.id);
          return has(await stackOf(x));
        };
        if (!(await added(i))) {
          if (i.partner && (await added(i.partner))) i = i.partner;
          else refuse(`Kdenlive would not put ${o.id} on ${i.name}.`);
        }
        stack = await stackOf(i);
      }
      if (o.remove || o.set || o.on !== undefined) {
        const { now } = await this.change(i, (scene) => {
          const e = this.effectOf(scene, o.id);
          if (o.remove && BUILTIN in e.props) return (e.off = true); // Kdenlive only lets it be switched off
          if (o.remove) return scene.effects.splice(scene.effects.indexOf(e), 1);
          for (const [k, v] of Object.entries(o.set || {})) {
            if (!(k in e.props)) refuse(`${o.id} has no setting "${k}". It has: ${settings(e)}.`);
            e.props[k] = this.value(o.id, k, v, i, scene, e.props[k]);
          }
          e.lead = Object.keys(o.set || {}).filter((k) => isKeyed(o.set[k]));
          if (o.on !== undefined) e.off = !o.on;
        });
        stack = now;
        if (!!o.remove === has(stack)) refuse(`Kdenlive did not ${o.remove ? 'remove' : 'keep'} ${o.id} on ${i.name}.`);
      }
      const e = this.effectOf(stack, o.id);
      if (o.on !== undefined && e.off === o.on) refuse(`Kdenlive did not switch ${o.id} ${o.on ? 'on' : 'off'}.`);
      for (const [k, v] of Object.entries(o.set || {})) {
        const [got, want] = [parseKeys(e.props[k] ?? '')[0]?.v[0], Number(v)];
        if (!isKeyed(v) && Number.isFinite(want) && !(Math.abs(got - want) <= Math.abs(want) * 0.01 + 1e-3)) refuse(`${o.id}: Kdenlive turned ${k} ${v} into ${e.props[k]}; it is probably out of range.`);
      }
      if (!o.told) this.note(o.remove ? `removed ${o.id} from #${i.id} ${i.name}` : `${o.id} on ${i.tag}#${i.id}: ${settings(e)}${e.off ? ' (off)' : ''}`, i.id);
    }
  }

  // --- by eye ----------------------------------------------------------------

  /** The clips an op measures the picture of: [the example, ...the others]. */
  eyesOn(o) {
    if (o.like === undefined) refuse('match needs "like", the clip that looks right.');
    const picture = (i) => (i.audioTrack ? i.partner : i) ?? refuse(`${i.name} on ${i.tag} has no picture.`);
    const like = picture(this.clip(o.like));
    const all = o.clip !== undefined ? list(o.clip).map((r) => picture(this.clip(r))) : o.track !== undefined ? list(o.track).flatMap((t) => this.track(t).items).filter((i) => i.binId && !i.audioTrack) : refuse('match needs "clip" or "track".');
    return [like, ...new Set(all.filter((i) => i !== like))];
  }

  async measure(i) {
    this.bin ??= (await readProject(this.c)).bin;
    const b = this.bin.find((x) => x.id === String(i.binId));
    if (!b || !/^(video|image)/.test(b.kind)) refuse(`${i.name} is a ${b?.kind ?? 'clip'}, not footage, so its colours are not measured.`);
    return lookOfClip(tool(this.c.inst, 'ffmpeg'), i, b.file, b.kind === 'image', this.fps);
  }

  async measureAll(o) {
    const clips = this.eyesOn(o);
    await Promise.all(Array.from({ length: 3 }, async () => {
      for (let i; (i = clips.shift()); ) await this.measure(i);
    }));
  }

  // Brightness, contrast and cast like another clip, with the effect the user would take for it.
  async match(o) {
    const [like, ...others] = this.eyesOn(o);
    if (!others.length) refuse('There is no other clip to match.');
    const wheels = (s) => s.effects.find((e) => e.attrs.id === 'lift_gamma_gain' && !e.off)?.props;
    const p = wheels((await this.stack(like)).scene);
    const grade = p && ['r', 'g', 'b'].map((c) => Object.fromEntries(['lift', 'gamma', 'gain'].map((k) => [k, parseKeys(p[`${k}_${c}`] ?? (k === 'lift' ? '0' : '1'))[0].v[0]])));
    const want = lookOf(await this.measure(like), grade);
    for (const i of others) {
      const is = lookOf(await this.measure(i));
      const b = balance(is, want, o.strength);
      const round = (x) => Math.round(x * 1000) / 1000;
      const set = Object.fromEntries(['r', 'g', 'b'].flatMap((c, n) => ['lift', 'gamma', 'gain'].map((k) => [`${k}_${c}`, round(b.grade[n][k])])));
      await this.effect({ clip: i.id, id: 'lift_gamma_gain', set, told: true });
      const row = (k) => `${k} ${['r', 'g', 'b'].map((c) => set[`${k}_${c}`]).join(' ')}`;
      this.note(`${i.tag}#${i.id} ${i.name} like #${like.id}: ${inWords(is, b, o.strength !== undefined)}; ${row('lift')}, ${row('gamma')}, ${row('gain')}`, i.id);
    }
  }

  // Loudness in dB, on the sound half.
  async volume(o) {
    for (const ref of list(o.clip)) {
      const i = this.clip(ref);
      const a = i.audioTrack ? i : i.partner;
      if (!a) refuse(`${i.name} has no sound in the timeline.`);
      await this.effect({ clip: a.id, id: 'volume', set: { level: isKeyed(o.db) ? o.db : Number(o.db) } });
    }
  }

  // Kdenlive takes another font without a word if it does not know the one it is given.
  async font(o) {
    if (o.font === undefined) return o;
    const has = await this.c.request('fonts', { name: String(o.font) });
    const known = Object.keys(has);
    return { ...o, ...(pickFont(o, has) ?? refuse(`This computer has no font "${o.font}".${known.length ? ` It has: ${known.slice(0, 12).join(', ')}.` : ''} Name another, or leave font out.`)) };
  }

  async titleFile(o) {
    const frames = this.t(o.length ?? 4);
    let xml;
    try {
      xml = titleXml(o, { W: this.W, H: this.H, frames });
    } catch (e) {
      refuse(e.message);
    }
    const name = String(o.text).split('\n')[0].replace(/[^\p{L}\p{M}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Title';
    // The project keeps pointing at this file, so it lives with the project's other media.
    const file = freeName(path.join(mediaFolder(this.c), 'titles'), name, '.kdenlivetitle');
    fs.writeFileSync(file, xml);
    this.written.push(file);
    return file;
  }
}

// Kdenlive's mark on the effects every clip can have from the start: Transform, and Volume for sound.
const BUILTIN = 'kdenlive:builtin';

const settings = (e) => Object.entries(e.props).filter(([k]) => !k.startsWith('kdenlive:')).map(([k, v]) => `${k}=${v.length > 80 ? v.slice(0, 80) + '…' : v}`).join(', ');

const afterwards = (o) => `${o.close === false ? ', leaving the gap' : ' and closed the gap'}${list(o.keep).length ? `; ${list(o.keep).join(', ')} runs on` : ''}`;

const OPS = { place: 'place', cut: 'cut', trim: 'trim', move: 'move', delete: 'delete', remove: 'remove', gap: 'gap', slip: 'slip', speed: 'speed', fade: 'fade', crossfade: 'crossfade', enable: 'enable', track: 'track_set', marker: 'marker', animate: 'animate', transform: 'transform', effect: 'effect', volume: 'volume', duck: 'duck', match: 'match' };

// What the pointer says while an op is being done, and where it goes for it. Never raises: if an op
// makes no sense, the op itself says so.
export function scene(ed, o) {
  if (o.do === 'title') o = { length: 4, ...o, do: 'place', title: true };
  if (o.do === 'cut' && Array.isArray(o.at)) o = { ...o, at: o.at[0] };
  const short = (x) => String(x).replace(/\s+/g, ' ').slice(0, 40);
  try {
    const t = (v) => ed.t(v);
    const len = (x) => (o.length !== undefined ? t(o.length) : o.out !== undefined ? t(o.out) - t(o.in ?? 0) : x);
    const on = (ref) => ed.track(ref).id;
    switch (o.do) {
      case 'place': {
        const over = o.title && o.track === undefined ? ed.over(o) : null;
        const track = over ? (over.track ?? ed.tl.tracks[0]) : ed.track(o.track ?? 'V1');
        const from = over ? over.from : o.at === 'end' ? Math.max(0, ...track.items.map((i) => i.end)) : t(o.at ?? 0);
        const src = ed.bin?.find((b) => b.id === String(o.clip));
        return { at: { track: track.id, from, to: from + len(src?.length ?? t(4)) }, say: o.title ? `title “${short(o.text)}”` : `placing ${short(src?.name ?? (o.file ? path.basename(o.file) : o.clip))}` };
      }
      case 'cut': {
        const f = t(o.at);
        const track = o.clip !== undefined ? ed.clip(o.clip).track : o.track !== undefined && !Array.isArray(o.track) ? on(o.track) : -1;
        return { at: { track, from: f, to: f }, say: `cutting at ${ed.show(f)}` };
      }
      case 'remove':
        if (o.pauses || o.ranges) return { at: { from: t(o.from ?? 0), to: o.to === undefined ? Math.max(0, ...ed.tl.items.map((i) => i.end)) : t(o.to) }, say: o.pauses ? 'listening for pauses' : `taking out ${o.ranges.length} sections` };
        return { at: { from: t(o.from), to: t(o.to) }, say: `taking out ${ed.show(t(o.from))}–${ed.show(t(o.to))}` };
      case 'gap':
        return { at: { track: o.track !== undefined ? on(o.track) : -1, from: t(o.at), to: t(o.at) }, say: `making room at ${ed.show(t(o.at))}` };
      case 'marker':
        return { at: { from: t(o.at), to: t(o.at) }, say: o.delete ? 'removing a marker' : `marker “${short(o.text ?? '')}”` };
      case 'track':
        return { at: { track: on(o.track), from: 0, to: 0 }, say: 'setting up the track' };
      case 'add_track':
        return { say: 'adding a track' };
      case 'match': {
        const [, ...clips] = ed.eyesOn(o);
        return { at: { clips: clips.map((i) => i.id) }, say: `matching the colours of ${clips.length > 1 ? `${clips.length} clips` : short(clips[0]?.name ?? '')}` };
      }
      default: {
        const clips = list(o.clip).map((r) => ed.clip(r));
        const name = clips.length > 1 ? `${clips.length} clips` : short(clips[0]?.name ?? '');
        const doing = { trim: 'trimming', move: 'moving', slip: 'slipping', delete: 'deleting', speed: 'changing the speed of', fade: 'fading', crossfade: 'cross-fading', enable: o.on ? 'switching on' : 'switching off', animate: 'animating', transform: 'placing', volume: 'setting the volume of', duck: 'listening, then lowering' }[o.do];
        return { at: clips.length ? { clips: clips.map((i) => i.id) } : { track: on(o.track), from: 0, to: 0 }, say: o.do === 'effect' ? `${o.remove ? 'removing' : 'setting'} ${o.id}` : `${doing} ${name}` };
      }
    }
  } catch {
    return { say: o.title ? 'title' : o.do };
  }
}

// The words each op knows. One it does not know is not passed over: the edit would look done and not be.
const WORDS = {
  place: 'clip file track at in out length only room animate',
  title: 'text at length track room animate position size font weight bold italic spacing color align box outline outline_color shadow typewriter in out zoom keys',
  cut: 'at track clip',
  trim: 'clip start end ripple',
  move: 'clip at by track',
  slip: 'clip by',
  delete: 'clip ripple',
  remove: 'from to ranges pauses of leave keep close',
  gap: 'at length track',
  speed: 'clip percent keep_pitch',
  enable: 'clip on',
  fade: 'clip in out only',
  crossfade: 'clip length side',
  animate: 'clip in out duration out_duration ease out_ease zoom keys',
  transform: 'clip scale x y rotate opacity',
  effect: 'clip track id set remove on',
  match: 'clip track like strength',
  volume: 'clip db',
  duck: 'clip track under db fade',
  marker: 'at text category delete',
  track: 'track name lock off',
  add_track: 'kind name above below',
};
function known(ops) {
  ops.forEach((o, n) => {
    const words = WORDS[o.do].split(' ');
    const odd = Object.keys(o).filter((k) => k !== 'do' && o[k] !== undefined && !words.includes(k === 'clips' ? 'clip' : k));
    if (odd.length) refuse(`${ops.length > 1 ? `Op ${n + 1} (${o.do})` : o.do} does not know ${odd.map((k) => `"${k}"`).join(', ')}. It takes ${words.filter((k) => o.do !== 'title' || !['in', 'out', 'zoom', 'keys'].includes(k)).join(', ')}. The timeline is unchanged.`);
  });
}

/** Run a list of edits as one undo step. All of them happen, or none. */
export async function edit(c, { ops, label, agent, quick }, me = crew.as(agent)) {
  if (!Array.isArray(ops) || !ops.length) refuse('edit needs a list of ops.');
  const bad = ops.find((o) => !(o?.do in OPS) && o?.do !== 'title' && o?.do !== 'add_track');
  if (bad) refuse(`Unknown op "${bad?.do}". Ops: ${[...Object.keys(OPS), 'title', 'add_track'].join(', ')}.`);
  known(ops);
  const ed = await Editor.on(c);
  Object.assign(ed, { base: me.base ?? stand(agent), who: agent });
  if (crew.watched()) {
    await ed.read();
    const first = scene(ed, current([ops[0]], ed, ed.base, agent)[0]);
    me.point(first.at, first.say);
  }
  return crew.inTurn(() => carryOut(ed, { ops, label, agent, quick }, me));
}

// All of it, or nothing: a clip that came into the bin for an edit that failed goes again.
async function carryOut(ed, what, me) {
  try {
    return await perform(ed, what, me);
  } catch (e) {
    if (e.code === 'gone') throw e;
    if (await withdraw(ed.c, ed.steps).catch(() => false)) for (const f of ed.written) fs.rmSync(f, { force: true });
    else e.message += ' What had come into the bin for it is still there, unused.';
    throw e;
  }
}

async function perform(ed, { ops, label, agent, quick }, me) {
  const { c } = ed;
  const names = ops.map((o) => o.do);

  // Files and titles go into the bin first: Kdenlive reads those in the background.
  const files = ops.filter((o) => o.do === 'place' && o.file).map((o) => o.file);
  const titles = new Map();
  for (const o of ops) if (o.do === 'title') titles.set(o, await ed.titleFile(await ed.font(o)));
  if (files.length || titles.size) {
    const got = await ed.bring([...new Set([...files, ...titles.values()])]);
    ops = ops.map((o) => {
      if (o.do === 'title') return { ...o, do: 'place', clip: got[titles.get(o)].id, length: o.length ?? 4, title: true };
      return o.file ? { ...o, clip: got[o.file].id } : o;
    });
  }

  await ed.read();
  ops = current(ops, ed, ed.base, agent);
  const free = await c.call('model', 'normalEdit');
  if (!free) refuse('Kdenlive is in Overwrite or Insert mode, where edits push or erase clips. Ask the user to switch the timeline back to Normal Mode.');

  // Each op is a step the user can follow: the pointer goes there, then it happens. Kdenlive stands
  // still during an edit, so it is given a moment in between to draw.
  const steps = ops.map((o, n) => ({ ...o, n }));
  const total = steps.length + ops.reduce((n, o) => n + Math.max(0, list(o.do === 'cut' ? o.at : o.ranges).length - 1), 0);
  const speed = (n) => (quick ? 40 : Math.round(Math.min(240, Math.max(40, 1400 / n)) / (crew.othersWait() ? 2 : 1)));
  let pace = speed(total);
  // Measuring takes a moment, and then it is known. Kdenlive does not have to stand still for it.
  for (const o of ops) {
    if (o.pauses || o.do === 'duck') await ed.hear(o).catch(() => {});
    if (o.do === 'match') await ed.measureAll(o).catch(() => {});
  }

  await c.request('transaction', { label: label || names.join(', '), agent }, 10000, 20000);
  try {
    while (steps.length) {
      let o = steps.shift();
      try {
        const parts = await ed.spread(o);
        if (parts) {
          const every = Math.ceil(parts.length / 60); // hundreds of steps go by faster than anybody could see
          steps.unshift(...parts.map((p, i) => ({ ...p, n: o.n, unseen: i % every > 0 })));
          if (o.pauses && pace) pace = speed(steps.length);
          continue;
        }
        if (o.title && o.track === undefined) o = await ed.upper(o);
        const now = crew.watched() && pace && !o.unseen ? scene(ed, o) : null;
        if (now) {
          me.point(now.at, now.say, { pace });
          await c.send('action', { name: 'claude_show' }).catch(() => (pace = 0));
        }
        const before = ed.touched.size;
        if (o.do === 'add_track') await addTrack(ed, o);
        else await ed[OPS[o.do]](o);
        if (o.title && (o.in !== undefined || o.out !== undefined || o.zoom || o.keys)) refuse('Give a title its motion in "animate".');
        if (o.animate) await ed.animate({ ...o.animate, clip: o.do === 'place' ? 'last' : o.clip });
        if (now) me.click(o.do !== 'cut' && ed.touched.size > before ? { clips: [...ed.touched].slice(before) } : now.at);
      } catch (e) {
        if (ops.length > 1) e.message = `Op ${o.n + 1} (${o.title ? 'title' : o.do}): ${e.message}`;
        throw e;
      }
    }
    // The bridge shows a name tag of its own where there is no panel to do it better.
    await claim(c, ed.steps, () => c.send('commit', crew.watched() ? {} : { where: { clips: [...ed.touched] } }));
  } catch (e) {
    await c.send('rollback', {}, 10000).catch(() => {});
    e.message += e.code === 'gone' ? ' Kdenlive offers to recover the project when it is opened again.' : ' The timeline is unchanged.';
    throw e;
  }
  happened(agent, ed);
  // After a cut that moved the rest: where everything is now, so that nobody has to ask.
  if (ed.moved.some((m) => m.film)) ed.note(`Now:\n${describeTimeline(ed.tl, ed.fps, { from: Math.min(...ed.moved.map((m) => m.from + Math.min(m.by, 0))) - 1, limit: 30 })}`);
  return ed.lines;
}

// Kdenlive only offers this through its dialog, so fill that in.
async function addTrack(ed, o) {
  const audio = o.kind === 'audio';
  const same = ed.tl.tracks.filter((t) => t.audio === audio);
  const ref = o.above !== undefined ? ed.track(o.above) : o.below !== undefined ? ed.track(o.below) : same[0];
  const known = new Set(ed.tl.tracks.map((t) => t.id));
  const opened = ed.c.send('call', { object: 'timeline', name: 'beginAddTrack', args: [ref.id] }, 20000);
  opened.catch(() => {});
  let d;
  for (let i = 0; i < 40 && !d; i++) {
    await sleep(50);
    d = await ed.c.send('dialog', {}, 2000);
  }
  if (!d) refuse('Kdenlive did not open its Add Track dialog.');
  await ed.c.send('dialog_set', { name: audio ? 'audio_track' : 'video_track', value: true });
  if (o.name) await ed.c.send('dialog_set', { name: 'track_name', value: o.name });
  await ed.c.send('dialog_set', { name: 'before_select', value: o.below !== undefined ? 1 : 0 });
  await ed.c.send('dialog_click', { button: '@ok' });
  await opened;
  await ed.read();
  const t = ed.tl.tracks.find((x) => !known.has(x.id));
  if (!t) refuse('Kdenlive did not add the track.');
  if (o.name && t.name !== o.name) await ed.call('model', 'setTrackName', t.id, o.name);
  await ed.read();
  ed.note(`added track ${t.tag}${o.name ? ` "${o.name}"` : ''} (order now ${ed.tl.tracks.map((x) => x.tag).join(' ')})`);
}
