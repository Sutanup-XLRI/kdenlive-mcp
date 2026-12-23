// Where titles and graphics go on the timeline. For a graphic that is found out before it is drawn,
// not after, and the place is kept for it meanwhile.
import { KdenliveError } from './bridge.mjs';
import { projectInfo, readTimeline } from './project.mjs';
import { lengthOf } from './styles.mjs';
import { fmt, toFrames } from './time.mjs';

const refuse = (m) => {
  throw new KdenliveError('refused', m);
};

const kept = new Map();
export const letGo = (key) => kept.delete(key);
/** The film moved: the places that are kept go along. */
export function slide(to) {
  for (const r of kept.values()) {
    const from = to(r.from);
    if (from === r.from) continue;
    r.to += from - r.from;
    r.from = from;
    r.moved?.({ track: r.track, from: r.from, to: r.to });
  }
}

const taken = (t, from, to, key) => t.items.find((i) => i.start < to && i.end > from) || [...kept].find(([k, r]) => k !== key && r.track === t.id && r.from < to && r.to > from)?.[1];
/** The lowest video track above the footage that is free there, if there is one. */
export function above(tl, from, to, key) {
  const video = tl.tracks.filter((t) => !t.audio).reverse();
  return (video.length > 1 ? video.slice(1) : video).find((t) => !t.locked && !taken(t, from, to, key));
}

/** Fill in what a graphic leaves open: its length, and that a sweep has its middle on the cut it hides. */
export function complete(a, fps) {
  const duration = a.duration ?? (a.style ? lengthOf(a) : 4);
  if (a.style !== 'sweep' || a.at === 'end') return { ...a, duration };
  return { ...a, duration, at: `${Math.max(0, toFrames(a.at, fps) - Math.floor(toFrames(duration, fps) / 2))}f` };
}

// One after the other, so that two graphics never get the same place.
let line = Promise.resolve();
/** Keeps a place for a graphic. If every upper track is taken there, `add` can make another one. */
export function roomFor(...x) {
  const found = line.then(() => find(...x));
  line = found.catch(() => {});
  return found;
}

async function find(c, a, key, add) {
  const { fps } = await projectInfo(c);
  let tl = await readTimeline(c);
  const length = toFrames(a.duration, fps);
  const start = (t) => (a.at === 'end' ? Math.max(0, ...(t?.items ?? tl.items).map((i) => i.end)) : toFrames(a.at ?? 0, fps));
  const keep = (t, from) => {
    const at = { track: t.id, from, to: from + length, name: a.name || 'another graphic' };
    kept.set(key, at);
    return at;
  };
  if (a.track !== undefined) {
    const is = (x) => x?.toLowerCase() === String(a.track).toLowerCase();
    const t = tl.tracks.find((x) => is(x.tag)) || tl.tracks.find((x) => x.name && is(x.name));
    if (!t || t.audio) refuse(`There is no video track "${a.track}". Tracks: ${tl.tracks.map((x) => x.tag).join(', ')}.`);
    const from = start(t);
    const there = taken(t, from, from + length, key);
    if (t.locked) refuse(`${t.tag} is locked.`);
    if (there) refuse(`${t.tag} is not free from ${fmt(from, fps)} to ${fmt(from + length, fps)}: ${there.name} is there. Leave track out to use the next free one, or choose another time.`);
    return keep(t, from);
  }
  const from = start();
  let t = above(tl, from, from + length, key);
  if (!t && add) {
    await add();
    tl = await readTimeline(c);
    t = above(tl, from, from + length, key);
  }
  return t ? keep(t, from) : refuse(`No upper video track is free from ${fmt(from, fps)} to ${fmt(from + length, fps)}.`);
}
