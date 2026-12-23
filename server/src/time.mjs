// Times go in and out as people say them: 12.5 (seconds), "1:23.5", "0:47:50", "00:01:23:12", "120f".
export function toFrames(v, fps) {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v * fps);
  const s = String(v ?? '').trim();
  if (/^=?-?\d+f$/.test(s)) return parseInt(s.replace('=', ''), 10); // "=120f": as it is right now, see shifts.mjs
  if (/^-?\d+(\.\d+)?s?$/.test(s)) return Math.round(parseFloat(s) * fps);
  const neg = s.startsWith('-');
  const p = s.replace(/^-/, '').split(':');
  if (p.length < 2 || p.length > 4 || !p.every((x) => /^\d+(\.\d+)?$/.test(x))) {
    throw new Error(`"${v}" is not a time. Use seconds (12.5), "m:ss.cc", "h:mm:ss", "hh:mm:ss:ff" or frames ("120f").`);
  }
  let extra = 0;
  if (p.length === 4) extra = parseInt(p.pop(), 10);
  const secs = p.reduce((a, x) => a * 60 + parseFloat(x), 0);
  const f = Math.round(secs * fps) + extra;
  return neg ? -f : f;
}

export function fmt(frames, fps) {
  const neg = frames < 0;
  const cs = Math.round((Math.abs(frames) / fps) * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor(cs / 6000) % 60;
  const s = String(Math.floor(cs / 100) % 60).padStart(2, '0');
  const c = cs % 100 ? '.' + String(cs % 100).padStart(2, '0').replace(/0$/, '') : '';
  return (neg ? '-' : '') + (h ? `${h}:${String(m).padStart(2, '0')}` : m) + `:${s}${c}`;
}

// "tighten the opening 0:10-0:40" says where a helper is going to work.
export function stretch(what, fps) {
  const m = what.match(/(\d+(?::\d+)+(?:\.\d+)?|\d+(?:\.\d+)?(?=\s*s?\s*(?:-|–|to)\s*\d+(?:\.\d+)?\s*s\b))\s*s?\s*(?:-|–|to)\s*(\d+(?::\d+)*(?:\.\d+)?)/);
  if (!m) return null;
  const [from, to] = [toFrames(m[1], fps), toFrames(m[2], fps)];
  return to > from ? { from, to } : null;
}
