// Reading and rewriting a clip's effect stack, in the XML form Kdenlive itself copies and pastes.
const ent = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&', '&#xd;': '\r', '&#xa;': '\n', '&#x9;': '\t' };
export const unescape = (s) => s.replace(/&(?:lt|gt|quot|apos|amp|#xd|#xa|#x9);/gi, (m) => ent[m.toLowerCase()]);
export const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const attrs = (s) => Object.fromEntries([...s.matchAll(/([\w:.-]+)="([^"]*)"/g)].map((m) => [m[1], unescape(m[2])]));

const BLOCK = /<effects\b[^>]*?\/>|<effects\b[\s\S]*?<\/effects>/;

export function parseScene(xml) {
  const clip = attrs(xml.match(/<clip\b([^>]*)>/)?.[1] || '');
  const block = xml.match(BLOCK)?.[0] || '';
  const effects = [...block.matchAll(/<effect\b([^>]*?)(?:\/>|>([\s\S]*?)<\/effect>)/g)].map((m) => {
    const props = {};
    for (const [, name, value] of (m[2] || '').matchAll(/<property\s+name="([^"]*)"\s*(?:\/>|>([\s\S]*?)<\/property>)/g)) {
      if (value || !(unescape(name) in props)) props[unescape(name)] = unescape(value || ''); // its own marks come twice, the second time empty
    }
    return { attrs: attrs(m[1]), props };
  });
  return { in: +clip.in || 0, out: +clip.out || 0, effects };
}

export function writeScene(xml, scene) {
  const body = scene.effects
    .map((e) => {
      const a = Object.entries(e.attrs).map(([k, v]) => ` ${k}="${escape(v)}"`).join('');
      const p = Object.entries(e.props).map(([k, v]) => `<property name="${escape(k)}">${escape(v)}</property>`).join('');
      return `<effect${a}>${p}</effect>`;
    })
    .join('');
  return xml.replace(BLOCK, () => `<effects parentIn="${scene.in}">${body}</effects>`);
}

// "50C=-1920 0 1920 1080 1;75=..." -> [{f, ease, v:[numbers]}]; a plain value is one key.
export function parseKeys(s, at = 0) {
  return String(s)
    .split(';')
    .filter((x) => x.trim())
    .map((k) => {
      const m = k.match(/^\s*(-?\d+)([^\d=\s]?)=(.*)$/);
      return { f: m ? +m[1] : at, ease: m ? m[2] : '', v: (m ? m[3] : k).trim().split(/\s+/).map((x) => parseFloat(x)) };
    });
}

const num = (x) => String(+x.toFixed(4));
export const writeKeys = (keys) => keys.map((k) => `${k.f}${k.ease}=${k.v.map(num).join(' ')}`).join(';');

export function valueAt(keys, f) {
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

/**
 * Kdenlive wants the keyframes of all settings of an effect at the same times, and warns the user
 * about each one it has to add. A setting that lacks one gets the value it has there anyway.
 * @param animated [{name, fallback}]  the settings that can change over time
 * @param lead     names of those that were just written: their times count, not old ones at which nothing happens
 */
export function align(props, animated, at, lead = []) {
  const plain = (v) => v !== undefined && parseKeys(v, at).length > 0 && String(v).split(';').every((k) => /^\s*(-?\d+[^\d=\s]?=)?\s*-?[\d.]+(e-?\d+)?(\s+-?[\d.]+(e-?\d+)?)*\s*$/.test(k));
  // Newer versions of Kdenlive have more of them than the description of the effect that was read.
  const more = Object.keys(props).filter((k) => /=[^;]*;\s*-?\d+[^\d=\s]?=/.test(props[k]) && !animated.some((a) => a.name === k)).map((name) => ({ name }));
  const all = [...animated, ...more].map(({ name, fallback }) => [name, props[name] ?? fallback]).filter(([, v]) => plain(v)).map(([name, v]) => [name, parseKeys(v, at)]);
  const still = (keys) => keys.every((k) => String(k.v) === String(keys[0].v));
  const led = all.some(([name]) => lead.includes(name));
  const times = [...new Set(all.filter(([name, keys]) => !led || lead.includes(name) || !still(keys)).flatMap(([, keys]) => keys.map((k) => k.f)))].sort((a, b) => a - b);
  if (times.length < 2 && all.every(([, keys]) => keys.length < 2)) return;
  for (const [name, keys] of all) {
    if (keys.length === times.length && keys.every((k, n) => k.f === times[n])) continue;
    props[name] = writeKeys(times.map((f) => keys.find((k) => k.f === f) || { f, ease: keys.filter((k) => k.f < f).pop()?.ease ?? '', v: valueAt(keys, f) }));
  }
}

// What an effect parameter may look like when it changes over time: [[t, value, ease?], ...]
export const isKeyed = (v) => Array.isArray(v) && v.length > 0 && v.every(Array.isArray);

// Kdenlive's copy format forgets whether an effect is switched off once the clip has been
// pasted onto; the project file does not. Finds the clip there by place, length, source and
// effects, and answers with one on/off flag per effect (null if two clips cannot be told apart).
export function effectsOff(xml, fps, { start, duration, binId, ids }) {
  const frames = (s) => {
    if (/^-?\d+$/.test(s)) return +s;
    const [h, m, sec] = String(s).replace(',', '.').split(':').map(Number);
    return Math.round((h * 3600 + m * 60 + sec) * fps);
  };
  const found = new Set();
  for (const [, body] of xml.matchAll(/<playlist\b[^>]*>([\s\S]*?)<\/playlist>/g)) {
    let pos = 0;
    for (const m of body.matchAll(/<blank\b([^>]*)\/>|<entry\b([^>]*?)(?:\/>|>([\s\S]*?)<\/entry>)/g)) {
      if (m[1] !== undefined) {
        pos += frames(attrs(m[1]).length);
        continue;
      }
      const a = attrs(m[2]);
      const len = frames(a.out) - frames(a.in) + 1;
      if (pos === start && len === duration && prop(m[3] || '', 'kdenlive:id') === String(binId)) {
        const filters = [...(m[3] || '').matchAll(/<filter\b[^>]*>([\s\S]*?)<\/filter>/g)].map((f) => f[1]).filter((f) => prop(f, 'kdenlive_id'));
        if (filters.map((f) => prop(f, 'kdenlive_id')).join() === ids.join()) found.add(filters.map((f) => (parseInt(prop(f, 'disable'), 10) === 1 ? 1 : 0)).join(''));
      }
      pos += len;
    }
  }
  return found.size === 1 ? [...[...found][0]].map((x) => x === '1') : null;
}
const prop = (xml, name) => unescape(xml.match(new RegExp(`<property name="${name}">([^<]*)</property>`))?.[1] || '');
