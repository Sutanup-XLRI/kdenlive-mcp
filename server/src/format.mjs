// The format of a project: what people call it, and what Kdenlive calls it.
import fs from 'node:fs';
import path from 'node:path';
import { KdenliveError } from './bridge.mjs';
import { attrs } from './effects.mjs';

const FILM = { 23.98: 24, 23.976: 24, 29.97: 30, 47.95: 48, 59.94: 60, 119.88: 120 }; // the American rates: times 1000/1001
const SIZE = [
  [/\b4k\b|\buhd\b/, 3840, 2160],
  [/\b2\.?5k\b|\bqhd\b/, 2560, 1440],
  [/\bsquare\b|\b1:1\b/, 1080, 1080],
  [/\bhd\b|\bfullhd\b|landscape|horizontal|wide|\b16:9\b/, 1920, 1080],
];

/** "1080p60", "1920x1080 60", "vertical 30 fps", "4k 25" → {w, h, num, den}. Without a frame rate it is 30. */
export function parseFormat(text) {
  let t = String(text ?? '').toLowerCase().replace(/[×*]/g, 'x').replace(/(\d),(\d)/g, '$1.$2');
  let w;
  let h;
  const upright = /vertical|portrait|upright|\breels?\b|\bshorts?\b|\bstory\b|\bstories\b|tiktok|\b9:16\b/.test(t);
  const take = (re) => {
    const m = t.match(re);
    if (m) t = t.replace(m[0], ' ');
    return m;
  };
  let m = take(/\b(\d{3,4})\s*x\s*(\d{3,4})(?!\d)p?/);
  if (m) [w, h] = [+m[1], +m[2]];
  else if ((m = take(/\b(480|720|1080|1440|2160|4320)\s*p?(?=\d|\b)/))) [w, h] = [2 * Math.round((+m[1] * 8) / 9), +m[1]];
  else {
    m = SIZE.find(([re]) => re.test(t));
    if (m) [, w, h] = m;
    else if (upright) [w, h] = [1080, 1920];
  }
  if (!w) throw new KdenliveError('refused', `"${text}" is not a format. Give the size and the frame rate, such as "1920x1080 60" or "vertical 1080x1920 30".`);
  if (upright && w > h) [w, h] = [h, w];
  t = t.replace(/\d+:\d+|\b\d(?:\.\d)?k\b/g, ' ');
  const rate = +(t.match(/\d{2,3}(?:\.\d+)?/)?.[0] ?? 30);
  if (w % 2 || h % 2 || rate < 5 || rate > 240) throw new KdenliveError('refused', `"${text}" is not a format Kdenlive can use.`);
  const near = Object.keys(FILM).find((k) => Math.abs(k - rate) < 0.006);
  if (near) return { w, h, num: FILM[near] * 1000, den: 1001 };
  const g = gcd(Math.round(rate * 1000), 1000);
  return { w, h, num: Math.round(rate * 1000) / g, den: 1000 / g };
}
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

export const describeFormat = ({ w, h, num, den = 1 }) => `${w}x${h}${h > w ? ' (vertical)' : w === h ? ' (square)' : ''}, ${+(num / den).toFixed(3)} fps`;

/** Kdenlive's own name for a format, or null if its list does not have it. */
export async function formatName(c, want) {
  const { own } = await c.send('format_folders');
  const bin = path.dirname(c.inst.exe);
  const mlt = [process.env.MLT_PROFILES_PATH, path.join(bin, 'share', 'mlt', 'profiles'), path.join(bin, '..', 'share', 'mlt', 'profiles'), path.join(bin, '..', 'share', 'mlt-7', 'profiles')];
  // Of two that are the same, newer versions of Kdenlive only know the one in their own folder.
  for (const [dir, name] of [...own.map((d) => [d, (f) => d.replace(/\/*$/, '/') + f]), ...mlt.filter(Boolean).map((d) => [d, (f) => f])]) {
    let files = [];
    try {
      files = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of files) {
      let p;
      try {
        p = Object.fromEntries(fs.readFileSync(path.join(dir, f), 'utf8').split('\n').map((l) => l.trim().split('=')));
      } catch {
        continue;
      }
      if (+p.width === want.w && +p.height === want.h && +p.frame_rate_num * want.den === want.num * +p.frame_rate_den && +p.progressive === 1 && +p.sample_aspect_num === +p.sample_aspect_den) return name(f);
    }
  }
  return null;
}

/** The text of a project file, with another format. Only right for a project without clips. */
export function inFormat(xml, { w, h, num, den }) {
  const r = gcd(w, h);
  const all = { description: `${w}x${h} ${+(num / den).toFixed(2)} fps`, width: w, height: h, frame_rate_num: num, frame_rate_den: den, progressive: 1, sample_aspect_num: 1, sample_aspect_den: 1, display_aspect_num: w / r, display_aspect_den: h / r, colorspace: 709 };
  return xml
    .replace(/<profile\b[^>]*\/>/, (m) => `<profile ${Object.entries({ ...attrs(m), ...all }).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`)
    .replace(/(<property name="kdenlive:docproperties\.profile">)[^<]*/g, '$1');
}
