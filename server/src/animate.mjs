// Motion, written as Kdenlive's own Transform keyframes. Nothing is rendered: the user can
// drag, retime or delete every key in Kdenlive afterwards.
import { parseKeys, writeKeys } from './effects.mjs';

// Kdenlive's easing codes. A key's code shapes the stretch from that key to the next.
export const EASE = {
  linear: '', hold: '|', soft: '$',
  in: 'g', out: 'h', 'fast-in': 'p', 'fast-out': 'q',
  'spring-in': 'y', spring: 'z', 'bounce-in': 'B', bounce: 'C',
};
const ENTER = { smooth: 'h', linear: '', fast: 'q', spring: 'z', bounce: 'C', soft: '$' };
const LEAVE = { smooth: 'g', linear: '', fast: 'p', spring: 'y', bounce: 'B', soft: '$' };
export const MOVES = ['left', 'right', 'top', 'bottom', 'fade', 'zoom', 'pop', 'spin'];

const pick = (table, name, fallback) => {
  if (name === undefined) return table[fallback];
  if (!(name in table)) throw new Error(`Unknown ease "${name}". Choose from: ${Object.keys(table).join(', ')}.`);
  return table[name];
};

// State vector: x y w h opacity rotation
const scaled = ([x, y, w, h, o, r], s, fx = 0.5, fy = 0.5) => [x + (w - w * s) * fx, y + (h - h * s) * fy, w * s, h * s, o, r];

function valueAt(keys, f) {
  if (f <= keys[0].f) return keys[0].v;
  for (let i = 1; i < keys.length; i++) {
    if (f <= keys[i].f) {
      const a = keys[i - 1];
      const b = keys[i];
      if (f === b.f) return b.v;
      if (a.ease === '|') return a.v;
      const t = (f - a.f) / (b.f - a.f);
      return a.v.map((x, n) => x + (b.v[n] - x) * t);
    }
  }
  return keys[keys.length - 1].v;
}

function merge(rect, rotation) {
  const frames = [...new Set([...rect, ...rotation].map((k) => k.f))].sort((a, b) => a - b);
  return frames.map((f) => {
    const own = rect.find((k) => k.f === f) || rotation.find((k) => k.f === f);
    const r = valueAt(rect, f);
    return { f, ease: own.ease, v: [r[0], r[1], r[2], r[3], r[4] ?? 1, valueAt(rotation, f)[0] || 0] };
  });
}

// The off-stage state a clip comes from or goes to.
function away(move, base, W, H) {
  let v = [...base];
  let spring = false;
  for (const m of String(move).split('+').map((x) => x.trim())) {
    if (m === 'left') v[0] = -v[2];
    else if (m === 'right') v[0] = W;
    else if (m === 'top') v[1] = -v[3];
    else if (m === 'bottom') v[1] = H;
    else if (m === 'fade') v[4] = 0;
    else if (m === 'zoom') v = scaled(v, 0.01);
    else if (m === 'pop') {
      v = scaled(v, 0.4);
      v[4] = 0;
      spring = true;
    } else if (m === 'spin') {
      v = scaled(v, 0.01);
      v[5] -= 180;
    } else throw new Error(`Unknown move "${m}". Choose from: ${MOVES.join(', ')} (combine with +, e.g. "left+fade").`);
  }
  return { v, spring };
}

/**
 * @param current {rect?: string, rotation?: string}  what the Transform effect holds now
 * @param clip    {in, length, W, H, frames(t)}       in/length in frames; frames() converts a time
 * @param spec    {in?, out?, duration?, out_duration?, ease?, out_ease?, zoom?, keys?, rest?}
 */
export function animate(current, clip, spec) {
  const { W, H } = clip;
  const first = clip.in;
  const last = clip.in + clip.length - 1;
  let keys = merge(parseKeys(current.rect || `0 0 ${W} ${H} 1`, first), parseKeys(current.rotation || '0', first));
  keys = keys.map((k) => ({ ...k, f: Math.min(Math.max(k.f, first), last) })).filter((k, i, a) => i === 0 || k.f > a[i - 1].f);
  const inside = (t) => Math.min(last, Math.max(first, first + clip.frames(t)));

  if (spec.rest) keys = [{ f: first, ease: '', v: place(valueAt(keys, last), spec.rest, W, H) }];

  if (spec.keys) {
    const base = keys.length === 1 ? keys[0].v : valueAt(keys, first);
    let prev = { x: 0, y: 0, scale: 1, rotate: 0, opacity: base[4] };
    const out = [...spec.keys].map((k) => ({ ...k, f: inside(k.t ?? 0) })).sort((a, b) => a.f - b.f);
    keys = out.map((k) => {
      prev = { ...prev, ...Object.fromEntries(['x', 'y', 'scale', 'rotate', 'opacity'].filter((n) => k[n] !== undefined).map((n) => [n, k[n]])) };
      const v = scaled(base, prev.scale);
      return { f: k.f, ease: pick(EASE, k.ease, 'soft'), v: [v[0] + prev.x, v[1] + prev.y, v[2], v[3], prev.opacity, base[5] + prev.rotate] };
    });
    keys = keys.filter((k, i) => i === keys.length - 1 || keys[i + 1].f !== k.f);
    if (keys[0].f > first) keys.unshift({ f: first, ease: '', v: [...keys[0].v] });
  }

  if (spec.zoom) {
    const z = spec.zoom;
    const a = inside(z.start ?? 0);
    const b = z.duration === undefined ? last : inside(clip.asSeconds(a - first) + z.duration);
    const base = valueAt(keys, a);
    const at = (s) => scaled(base, s, (z.x ?? 50) / 100, (z.y ?? 50) / 100);
    keys = [
      ...keys.filter((k) => k.f < a),
      { f: a, ease: pick(EASE, z.ease, 'linear'), v: at(z.from ?? 1) },
      { f: b, ease: '', v: at(z.to ?? 1.15) },
    ];
  }

  const span = (d) => Math.max(1, Math.min(clip.frames(d), clip.length - 1));
  if (spec.in) {
    const end = first + span(spec.duration ?? 0.5);
    const base = valueAt(keys, end);
    const { v, spring } = away(spec.in, base, W, H);
    keys = [{ f: first, ease: pick(ENTER, spec.ease, spring ? 'spring' : 'smooth'), v }, ...(keys.some((k) => k.f === end) ? [] : [{ f: end, ease: '', v: base }]), ...keys.filter((k) => k.f >= end)];
  }
  if (spec.out) {
    const start = last - span(spec.out_duration ?? spec.duration ?? 0.5);
    const base = valueAt(keys, start);
    const { v } = away(spec.out, base, W, H);
    keys = [...keys.filter((k) => k.f < start), { f: start, ease: pick(LEAVE, spec.out_ease ?? (spec.in ? undefined : spec.ease), 'smooth'), v: base }, { f: last, ease: '', v }];
  }
  return {
    rect: writeKeys(keys.map((k) => ({ ...k, v: k.v.slice(0, 5) }))),
    rotation: writeKeys(keys.map((k) => ({ ...k, v: [k.v[5]] }))),
    count: keys.length,
  };
}

// A resting position: scale 1 fills the frame; x and y are the picture's centre in percent.
function place(now, r, W, H) {
  const s = r.scale ?? now[2] / W;
  const cx = r.x !== undefined ? (r.x / 100) * W : now[0] + now[2] / 2;
  const cy = r.y !== undefined ? (r.y / 100) * H : now[1] + now[3] / 2;
  return [cx - (W * s) / 2, cy - (H * s) / 2, W * s, H * s, r.opacity ?? now[4], r.rotate ?? now[5]];
}
