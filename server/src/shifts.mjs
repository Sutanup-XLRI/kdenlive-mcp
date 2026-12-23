// Several helpers edit at the same time, each with the times it was given when it started. When one
// of them takes something out of the film, everything after it moves, and what the others hold is
// old. So every such move is written down here. A call from somebody who has not heard of it yet is
// brought up to date before it is carried out, and its answer says what moved.
import { KdenliveError } from './bridge.mjs';
import { slide } from './room.mjs';
import { fmt, toFrames } from './time.mjs';

const moves = []; // {who, name, fps, tracks: that moved, film: whether the footage did, from, by}
const cuts = []; // {who, name, id, right}: a clip cut in two; the right part has a new id
const known = new Map(); // who has heard how much
const now = () => ({ moves: moves.length, cuts: cuts.length });
const key = (who) => String(who || '').trim().toLowerCase().replace(/^claude$/, '');

/** How much the sender of a call knows. A helper that just started knows what Claude knew then. */
export function stand(who) {
  const [me, claude] = [known.get(key(who)), known.get('')];
  if (!me || (key(who) && claude?.at > me.at)) return claude?.next ?? now();
  return Date.now() - me.at < 250 ? me.base : me.next; // calls that were written in one go come right after each other
}

export const heard = (who, base = now()) => known.set(key(who), { base, next: now(), at: Date.now() });

/** An edit is done: what it moved and cut. */
export function happened(who, { moved, split, fps }) {
  const by = { who: key(who), name: who || 'Claude', fps };
  for (const m of moved) {
    moves.push({ ...by, ...m });
    if (m.film) slide(along([m]));
  }
  for (const s of split) cuts.push({ ...by, ...s });
}

const along = (news) => (f) => news.reduce((t, m) => (t >= m.from ? t + m.by : Math.min(t, Math.max(m.from + Math.min(m.by, 0), 0))), f);
const before = (news) => (f) => news.reduceRight((t, m) => (t >= m.from + m.by ? t - m.by : t), f);
const others = (list, from, who) => list.slice(from).filter((x) => x.who !== key(who));

/** The parts of a clip that somebody else cut meanwhile, the clip itself first. */
function partsOf(id, base, who) {
  const all = [id];
  for (const c of others(cuts, base?.cuts ?? cuts.length, who)) if (all.includes(c.id)) all.push(c.right);
  return all;
}

const TIMES = { place: ['at'], title: ['at'], cut: ['at'], trim: ['start', 'end'], move: ['at'], remove: ['from', 'to'], gap: ['at'], marker: ['at'] };
// What can be done to all parts of a clip just as to the whole.
const WHOLE = ['effect', 'enable', 'transform', 'volume', 'duck', 'match'];
const keyed = (o) => o.do === 'volume' ? Array.isArray(o.db) : o.do === 'effect' && Object.values(o.set ?? {}).some(Array.isArray);

/** A time as somebody knows it, as it is now. What is not a time stays: "end", "playhead". */
export function currentTime(v, base, who, fps, track) {
  const news = others(moves, base?.moves ?? moves.length, who).filter((m) => (track === undefined ? m.film : m.tracks.includes(track)));
  if (!news.length || /^=/.test(v)) return v;
  try {
    const was = toFrames(v, fps);
    const is = along(news)(was);
    return is === was ? v : `=${is}f`;
  } catch {
    return v;
  }
}

/** The same for a list of edits, in the editor that is going to carry them out. */
export function current(ops, ed, base, who) {
  if (!others(moves, base.moves, who).length && !others(cuts, base.cuts, who).length) return ops;
  const helper = !!key(who); // Claude itself is told what moved, and may have known it already
  const time = (v, track) => (!helper ? v : Array.isArray(v) ? v.map((x) => time(x, track)) : currentTime(v, base, who, ed.fps, track));
  const id = (tag) => {
    try {
      return ed.track(tag).id;
    } catch {
      return undefined; // the edit itself says so
    }
  };
  const ref = (r, whole) => {
    const [, tag, at] = /^([^@]+)@(.+)$/.exec(r) ?? [];
    if (tag) return `${tag}@${time(at, id(tag))}`;
    const parts = /^#?\d+$/.test(r) ? partsOf(Number(String(r).replace('#', '')), base, who).map((x) => ed.tl.items.find((i) => i.id === x)).filter(Boolean) : [];
    if (parts.length < 2) return parts[0]?.id ?? r;
    if (whole) return parts.map((i) => i.id);
    throw new KdenliveError('refused', `#${r} was cut in the meantime. Its parts: ${parts.map((i) => `#${i.id} ${fmt(i.start, ed.fps)}–${fmt(i.end, ed.fps)}`).join(', ')}. Say which one. The timeline is unchanged.`);
  };
  return ops.map((o) => {
    const is = { ...o };
    for (const f of TIMES[o.do] ?? []) if (o[f] !== undefined) is[f] = time(o[f], ['cut', 'gap'].includes(o.do) && typeof o.track === 'string' ? id(o.track) : undefined);
    if (o.ranges) is.ranges = time(o.ranges);
    if (o.like !== undefined) is.like = [ref(o.like, true)].flat()[0];
    if (o.clip !== undefined && o.do !== 'place') {
      const refs = [o.clip].flat().flatMap((r) => ref(r, WHOLE.includes(o.do) && !keyed(o)));
      is.clip = Array.isArray(o.clip) || refs.length > 1 ? refs : refs[0];
    }
    // Music that ran on under a cut: its volume follows the film above it, which moved.
    if (helper && o.do === 'volume' && Array.isArray(o.db) && !Array.isArray(is.clip)) {
      const i = ed.look(is.clip);
      const news = i && others(moves, base.moves, who).filter((m) => m.film && !m.tracks.includes(i.track));
      if (news?.length) {
        const at = (t) => `${along(news)(i.start + ed.t(t)) - i.start}f`;
        is.db = o.db.map(([t, ...rest]) => [at(t), ...rest]);
      }
    }
    return is;
  });
}

/** What moved while somebody was not looking, in words. */
export function news(base, who) {
  const all = others(moves, base.moves, who).filter((m) => m.film);
  if (!all.length) return '';
  const { fps } = all[0];
  const names = [...new Set(all.map((m) => m.name))].join(' and ');
  // Each place as it was known, and as it is now.
  const places = all.map((m, n) => [before(all.slice(0, n))(m.from), along(all.slice(n))(m.from)]).sort((a, b) => a[0] - b[0]);
  const some = places.length > 6 ? [...places.slice(0, 5), places.at(-1)] : places;
  return `Meanwhile ${names} moved the film: ${some.map(([a, b]) => `what was at ${fmt(a, fps)} is now at ${fmt(b, fps)}`).join(', ')}.${key(who) ? ' Your times in this call were moved along. From now on use the new ones; clips that were cut have new ids.' : ''}`;
}

/** Another project is in front: nothing of this means anything there. */
export function forget() {
  moves.length = cuts.length = 0;
  known.clear();
}
