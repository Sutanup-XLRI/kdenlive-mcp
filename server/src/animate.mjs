// Motion, written as Kdenlive's own Transform keyframes. Nothing is rendered: the user can
// drag, retime or delete every key in Kdenlive afterwards.
import { parseKeys, valueAt, writeKeys } from './effects.mjs';

// Kdenlive's easing codes. A key's code shapes the stretch from that key to the next.
const CODES = {
  linear: '', hold: '|', soft: '$',
  in: 'g', out: 'h', 'fast-in': 'p', 'fast-out': 'q',
  'spring-in': 'y', spring: 'z', 'bounce-in': 'B', bounce: 'C',
};
// The same names everywhere. What eases by itself comes to rest when it enters and gathers speed when it leaves.
const ENTER = { smooth: 'h', fast: 'q', ...CODES };
const LEAVE = { ...ENTER, smooth: 'g', fast: 'p', spring: 'y', bounce: 'B' };
const KEYS = { ...ENTER, smooth: '$' };
export const EASES = Object.keys(ENTER);
export const MOVES = ['left', 'right', 'top', 'bottom', 'fade', 'zoom', 'pop', 'spin'];

const pick = (table, name, fallback) => {
  if (name === undefined) return table[fallback];
  if (!(name in table)) throw new Error(`Unknown ease "${name}". Choose from: ${EASES.join(', ')}.`);
  return table[name];
};
/** The code of an ease between two keys. */
export const easeCode = (name, fallback = 'linear') => pick(KEYS, name, fallback);

// State vector: x y w h opacity rotation
const scaled = ([x, y, w, h, o, r], s, fx = 0.5, fy = 0.5) => [x + (w - w * s) * fx, y + (h - h * s) * fy, w * s, h * s, o, r];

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

// Out of sight: before a clip has come in, or after it has left.
const gone = ([x, y, w, h, o], W, H) => o < 0.01 || w < W * 0.02 || x >= W - 1 || y >= H - 1 || x + w <= 1 || y + h <= 1;

// Keyframes as three things that change apart from each other: how the clip comes in, what it does then, how it leaves.
function split(keys, W, H) {
  let body = keys;
  let enter = null;
  let leave = null;
  if (body.length > 1 && gone(body[0].v, W, H) && !gone(body[1].v, W, H)) {
    enter = { v: body[0].v, ease: body[0].ease, frames: body[1].f - body[0].f };
    body = body.slice(1);
  }
  if (body.length > 1 && gone(body.at(-1).v, W, H) && !gone(body.at(-2).v, W, H)) {
    leave = { v: body.at(-1).v, ease: body.at(-2).ease, frames: body.at(-1).f - body.at(-2).f };
    body = body.slice(0, -1);
  }
  return { enter, body, leave };
}

// The clip rests somewhere else now: where does it come from, or go to, then?
function follow([x, y, w, h, o, r], was, now, W, H) {
  const [w2, h2] = [(w / was[2]) * now[2], (h / was[3]) * now[3]];
  const along = (p, size, home, home2, size2, edge) => {
    if (p === home) return home2;
    if (p + size <= 1) return -size2;
    return p >= edge - 1 ? edge : null;
  };
  const centre = (p, size, n) => now[n] + now[n + 2] / 2 + (p + size / 2 - was[n] - was[n + 2] / 2) - (n ? h2 : w2) / 2;
  return [along(x, w, was[0], now[0], w2, W) ?? centre(x, w, 0), along(y, h, was[1], now[1], h2, H) ?? centre(y, h, 1), w2, h2, o === was[4] ? now[4] : o, now[5] + r - was[5]];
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
  let { enter, body, leave } = split(keys, W, H);
  if (body.every((k) => String(k.v) === String(body[0].v))) body = [{ ...body[0], f: first }]; // it rests
  // An earlier fault can have left it invisible from start to end. Whoever animates it wants to see it.
  if (body.every((k) => k.v[4] < 0.01)) body = body.map((k) => ({ ...k, v: k.v.map((x, n) => (n === 4 ? 1 : x)) }));

  if (spec.rest) {
    const was = body.at(-1).v;
    const now = place(was, spec.rest, W, H);
    body = [{ f: first, ease: '', v: now }];
    if (enter) enter.v = follow(enter.v, was, now, W, H);
    if (leave) leave.v = follow(leave.v, was, now, W, H);
  }

  if (spec.keys) {
    const base = body[0].v;
    let prev = { x: 0, y: 0, scale: 1, rotate: 0, opacity: base[4] };
    body = [...spec.keys].map((k) => ({ ...k, f: inside(k.t ?? 0) })).sort((a, b) => a.f - b.f).map((k) => {
      prev = { ...prev, ...Object.fromEntries(['x', 'y', 'scale', 'rotate', 'opacity'].filter((n) => k[n] !== undefined).map((n) => [n, k[n]])) };
      const v = scaled(base, prev.scale);
      return { f: k.f, ease: easeCode(k.ease, 'soft'), v: [v[0] + prev.x, v[1] + prev.y, v[2], v[3], prev.opacity, base[5] + prev.rotate] };
    });
    body = body.filter((k, i) => i === body.length - 1 || body[i + 1].f !== k.f);
    if (body[0].f > first) body.unshift({ f: first, ease: '', v: [...body[0].v] });
    enter = leave = null;
  }

  if (spec.zoom) {
    const z = spec.zoom;
    const a = inside(z.start ?? 0);
    const b = z.duration === undefined ? last : inside(clip.asSeconds(a - first) + z.duration);
    const base = valueAt(body, a);
    const at = (s) => scaled(base, s, (z.x ?? 50) / 100, (z.y ?? 50) / 100);
    body = [
      ...body.filter((k) => k.f < a),
      { f: a, ease: easeCode(z.ease), v: at(z.from ?? 1) },
      { f: b, ease: '', v: at(z.to ?? 1.15) },
    ];
  }

  const all = last - first;
  const take = (d) => Math.max(1, Math.min(clip.frames(d), all));
  if (spec.in) enter = { move: spec.in, frames: take(spec.duration ?? 0.5) };
  if (spec.out) leave = { move: spec.out, frames: take(spec.out_duration ?? spec.duration ?? 0.5) };
  let a = all && enter ? enter.frames : 0;
  let b = all && leave ? leave.frames : 0;
  if (a && a + b > all) {
    a = b ? Math.max(1, Math.min(all - 1, Math.round((all * a) / (a + b)))) : all; // both get shorter if they do not fit
    b = Math.max(0, Math.min(b, all - a));
  }
  const [start, stop] = [first + a, last - b];
  keys = body.filter((k) => (!a || k.f > start) && (!b || k.f < stop));
  if (a) {
    const rest = valueAt(body, start);
    const { v, spring } = enter.move ? away(enter.move, rest, W, H) : enter;
    keys.unshift({ f: first, ease: enter.ease ?? pick(ENTER, spec.ease, spring ? 'spring' : 'smooth'), v }, { f: start, ease: body.filter((k) => k.f <= start).at(-1)?.ease ?? '', v: rest });
  }
  if (b) {
    const rest = valueAt(body, stop);
    if (keys.at(-1)?.f === stop) keys.pop();
    const { v } = leave.move ? away(leave.move, rest, W, H) : leave;
    keys.push({ f: stop, ease: leave.ease ?? pick(LEAVE, spec.out_ease ?? (spec.in ? undefined : spec.ease), 'smooth'), v: rest }, { f: last, ease: '', v });
  }
  return {
    rect: writeKeys(keys.map((k) => ({ ...k, v: k.v.slice(0, 5) }))),
    rotation: writeKeys(keys.map((k) => ({ ...k, v: [k.v[5]] }))),
    count: keys.length,
  };
}

/** Do these two move the same way? Kdenlive may round a little, and may add keys in between. */
export function sameMotion(got, want) {
  const close = (name, by) => {
    const has = parseKeys(got[name] ?? '');
    return has.length > 0 && parseKeys(want[name]).every((k) => k.v.every((x, n) => Math.abs((valueAt(has, k.f)[n] ?? 1) - x) <= (n === 4 ? 0.02 : by)));
  };
  return close('rect', 2) && close('rotation', 1);
}

// A resting position: scale 1 fills the frame; x and y are the picture's centre in percent.
function place(now, r, W, H) {
  const s = r.scale ?? now[2] / W;
  const cx = r.x !== undefined ? (r.x / 100) * W : now[0] + now[2] / 2;
  const cy = r.y !== undefined ? (r.y / 100) * H : now[1] + now[3] / 2;
  return [cx - (W * s) / 2, cy - (H * s) / 2, W * s, H * s, r.opacity ?? now[4], r.rotate ?? now[5]];
}
