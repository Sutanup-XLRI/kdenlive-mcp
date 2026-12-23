// Searching Kdenlive's own effect descriptions, so settings are looked up and not guessed.
import fs from 'node:fs';
import path from 'node:path';
import { attrs, unescape } from './effects.mjs';

const first = (s, tag) => unescape((s.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] || '').replace(/<!\[CDATA\[|\]\]>|<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
let cache;

function load(exe) {
  if (cache?.exe === exe) return cache.list;
  const bin = path.dirname(exe);
  const dir = [path.join(bin, 'data/kdenlive/effects'), path.join(bin, '../share/kdenlive/effects'), '/usr/share/kdenlive/effects'].find((d) => fs.existsSync(d));
  const byId = new Map();
  for (const f of dir ? fs.readdirSync(dir).filter((x) => x.endsWith('.xml')) : []) {
    const xml = fs.readFileSync(path.join(dir, f), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    // Later versions of an effect come later in its file and win.
    for (const m of xml.matchAll(/<effect\b([^>]*)>([\s\S]*?)<\/effect>/g)) {
      const a = attrs(m[1]);
      const id = a.id || a.tag;
      if (!id) continue;
      const params = [...m[2].matchAll(/<parameter\b([^>]*?)(?:\/>|>([\s\S]*?)<\/parameter>)/g)].map((p) => ({ ...attrs(p[1]), label: first(p[2] || '', 'name'), choices: first(p[2] || '', 'paramlistdisplay') }));
      byId.set(id, { id, audio: /audio/i.test(a.type || ''), name: first(m[2].replace(/<parameter[\s\S]*?<\/parameter>/g, ''), 'name'), about: first(m[2], 'description'), params });
    }
  }
  cache = { exe, list: [...byId.values()] };
  return cache.list;
}

const real = (v, p) => {
  const n = Number(v);
  const f = Number(p.factor);
  return Number.isFinite(n) && Number.isFinite(f) && f ? +(n / f).toFixed(4) : v;
};

const KEYED = /^(animated|animatedrect|geometry|keyframe|simplekeyframe|animatedfakerect|animatedpoint|animatedfakepoint|colorwheel)$/;
export const isAnimated = (exe, id, name) => KEYED.test(load(exe).find((e) => e.id === id)?.params.find((p) => p.name === name)?.type || '');

export const animated = (exe, id) =>
  (load(exe).find((e) => e.id === id)?.params || [])
    .filter((p) => KEYED.test(p.type || ''))
    .map((p) => ({ name: p.name, fallback: p.type === 'animatedpoint' ? p.default?.split(' ').slice(0, 2).join(' ') : p.default }));

function param(p) {
  if (['readonly', 'hidden'].includes(p.type) || !p.name) return null;
  const range = p.min !== undefined && p.max !== undefined && !/%/.test(p.min + p.max) ? ` ${real(p.min, p)}..${real(p.max, p)}` : '';
  const list = p.paramlist ? ` one of ${p.paramlist.split(';').slice(0, 14).join('|')}${p.choices ? ` (${p.choices.split(',').slice(0, 14).join('|')})` : ''}` : '';
  const keyed = KEYED.test(p.type || '') ? ' keyframes ok' : '';
  return `    ${p.name}${p.label && p.label !== p.name ? ` "${p.label}"` : ''}: ${p.type || 'text'}${range}${list}${p.default !== undefined ? ` default ${String(p.default).slice(0, 40)}` : ''}${keyed}`;
}

// usable: the ids Kdenlive really offers; it hides some that its files describe.
export function findEffects(exe, text, usable) {
  const list = load(exe).filter((e) => usable.has(e.id));
  if (!list.length) return 'Kdenlive\'s effect descriptions were not found next to the program.';
  const words = String(text || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return `${list.length} effects. Search with text, e.g. "blur", "chroma key", "compressor".`;
  const scored = list
    .map((e) => {
      const name = `${e.id} ${e.name}`.toLowerCase();
      const all = `${name} ${e.about}`.toLowerCase();
      if (!words.every((w) => all.includes(w))) return null;
      return { e, s: (e.id.toLowerCase() === words.join(' ') ? 100 : 0) + words.filter((w) => name.includes(w)).length * 10 - name.length / 100 };
    })
    .filter(Boolean)
    .sort((a, b) => b.s - a.s);
  if (!scored.length) return `No effect matches "${text}".`;
  const detail = scored.length <= 3 || scored[0].s >= 100 ? scored.slice(0, scored[0].s >= 100 ? 1 : 3) : [];
  const line = ({ e }) => `${e.id} – ${e.name}${e.audio ? ' (audio)' : ''}: ${e.about.slice(0, 110)}`;
  if (detail.length) return detail.map((x) => [line(x), ...x.e.params.map(param).filter(Boolean).slice(0, 30)].join('\n')).join('\n');
  return scored.slice(0, 20).map(line).join('\n') + (scored.length > 20 ? `\n…${scored.length - 20} more` : '') + '\nSearch an exact id for its settings.';
}
