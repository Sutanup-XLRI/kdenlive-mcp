// Reading and rewriting a clip's effect stack, in the XML form Kdenlive itself copies and pastes.
const ent = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&', '&#xd;': '\r', '&#xa;': '\n', '&#x9;': '\t' };
export const unescape = (s) => s.replace(/&(?:lt|gt|quot|apos|amp|#xd|#xa|#x9);/gi, (m) => ent[m.toLowerCase()]);
export const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const attrs = (s) => Object.fromEntries([...s.matchAll(/([\w:.-]+)="([^"]*)"/g)].map((m) => [m[1], unescape(m[2])]));

const BLOCK = /<effects\b[^>]*?\/>|<effects\b[\s\S]*?<\/effects>/;

export function parseScene(xml) {
  const clip = attrs(xml.match(/<clip\b([^>]*)>/)?.[1] || '');
  const block = xml.match(BLOCK)?.[0] || '';
  const effects = [...block.matchAll(/<effect\b([^>]*?)(?:\/>|>([\s\S]*?)<\/effect>)/g)].map((m) => ({
    attrs: attrs(m[1]),
    props: Object.fromEntries([...(m[2] || '').matchAll(/<property\s+name="([^"]*)"\s*(?:\/>|>([\s\S]*?)<\/property>)/g)].map((p) => [unescape(p[1]), unescape(p[2] || '')])),
  }));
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

// What an effect parameter may look like when it changes over time: [[t, value, ease?], ...]
export const isKeyed = (v) => Array.isArray(v) && v.length > 0 && v.every(Array.isArray);
