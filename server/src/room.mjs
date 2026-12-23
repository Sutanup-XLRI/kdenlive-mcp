// Where a graphic goes on the timeline. That is found out before it is drawn, not after, and the
// place is kept for it meanwhile.
import { KdenliveError } from './bridge.mjs';
import { projectInfo, readTimeline } from './project.mjs';
import { fmt, toFrames } from './time.mjs';

const refuse = (m) => {
  throw new KdenliveError('refused', m);
};

const kept = new Map();
export const letGo = (key) => kept.delete(key);

export async function roomFor(c, a, key) {
  const { fps } = await projectInfo(c);
  const tl = await readTimeline(c);
  const length = toFrames(a.duration ?? 4, fps);
  const start = (t) => (a.at === 'end' ? Math.max(0, ...(t?.items ?? tl.items).map((i) => i.end)) : toFrames(a.at ?? 0, fps));
  const others = [...kept].filter(([k]) => k !== key).map(([, r]) => r);
  const taken = (t, from) => t.items.find((i) => i.start < from + length && i.end > from) || others.find((r) => r.track === t.id && r.from < from + length && r.to > from);
  const keep = (t, from) => {
    const at = { track: t.id, from, to: from + length };
    kept.set(key, { ...at, name: a.name || 'another graphic' });
    return at;
  };
  if (a.track !== undefined) {
    const is = (x) => x?.toLowerCase() === String(a.track).toLowerCase();
    const t = tl.tracks.find((x) => is(x.tag)) || tl.tracks.find((x) => x.name && is(x.name));
    if (!t || t.audio) refuse(`There is no video track "${a.track}". Tracks: ${tl.tracks.map((x) => x.tag).join(', ')}.`);
    const from = start(t);
    const there = taken(t, from);
    if (t.locked) refuse(`${t.tag} is locked.`);
    if (there) refuse(`${t.tag} is not free from ${fmt(from, fps)} to ${fmt(from + length, fps)}: ${there.name} is there. Leave track out to use the next free one, or choose another time.`);
    return keep(t, from);
  }
  // The lowest free track above the footage.
  const video = tl.tracks.filter((t) => !t.audio).reverse();
  const from = start();
  const t = (video.length > 1 ? video.slice(1) : video).find((x) => !x.locked && !taken(x, from));
  return t ? keep(t, from) : refuse(`No upper video track is free from ${fmt(from, fps)} to ${fmt(from + length, fps)}. Add one first: edit {do:"add_track", kind:"video"}.`);
}
