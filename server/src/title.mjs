// Editable Kdenlive titles: the user can double-click one in the bin and change the words.
import { escape } from './effects.mjs';

const rgba = (c, fallback) => {
  const s = String(c ?? fallback).trim();
  const m = s.match(/^#?([0-9a-f]{6})([0-9a-f]{2})?$/i);
  if (!m) throw new Error(`"${c}" is not a colour. Use #rrggbb or #rrggbbaa.`);
  const n = (i) => parseInt(m[1].slice(i, i + 2), 16);
  return `${n(0)},${n(2)},${n(4)},${m[2] ? parseInt(m[2], 16) : 255}`;
};

const PLACES = { top: 0.12, 'upper-third': 0.25, center: 0.5, 'lower-third': 0.8, bottom: 0.9 };

export function titleXml(o, { W, H, frames }) {
  const lines = String(o.text).split('\n');
  const size = Math.round(o.size ?? H * 0.074);
  const align = { left: 1, right: 2, center: 4 }[o.align ?? 'center'];
  if (!align) throw new Error('align is left, center or right.');
  const y = typeof o.position === 'number' ? o.position / 100 : PLACES[o.position ?? 'center'];
  if (y === undefined) throw new Error(`position is ${Object.keys(PLACES).join(', ')} or a percentage from the top.`);
  const margin = Math.round(W * 0.06);
  const height = Math.round(lines.length * size * 1.35);
  const top = Math.round(Math.min(Math.max(H * y - height / 2, 0), H - height));
  const id = '<transform>1,0,0,0,1,0,0,0,1</transform>';
  const items = [];
  if (o.box) {
    const pad = Math.round(size * 0.35);
    items.push(`<item type="QGraphicsRectItem" z-index="0"><position x="0" y="${top - pad}">${id}</position><content brushcolor="${rgba(o.box)}" pencolor="0,0,0,0" penwidth="0" rect="0,0,${W},${height + 2 * pad}"/></item>`);
  }
  const style = {
    alignment: align, 'box-height': height, 'box-width': W - 2 * margin,
    font: o.font ?? 'Segoe UI', 'font-color': rgba(o.color, '#ffffff'), 'font-italic': o.italic ? 1 : 0,
    'font-outline': o.outline ?? 0, 'font-outline-color': rgba(o.outline_color, '#000000'),
    'font-pixel-size': size, 'font-underline': 0, 'font-weight': o.weight ?? (o.bold === false ? 400 : 700),
    'letter-spacing': o.spacing ?? 0, 'line-spacing': 0,
    shadow: `${o.shadow === false ? 0 : 1};#a0000000;${Math.max(2, Math.round(size / 12))};${Math.round(size / 30)};${Math.round(size / 30)}`,
    'tab-width': 80, typewriter: `${o.typewriter ? 1 : 0};${o.typewriter > 1 ? Math.round(o.typewriter) : 2};1;0;0`,
  };
  items.push(`<item type="QGraphicsTextItem" z-index="1"><position x="${margin}" y="${top}">${id}</position><content ${Object.entries(style).map(([k, v]) => `${k}="${escape(v)}"`).join(' ')}>${escape(lines.join('\n'))}</content></item>`);
  return `<kdenlivetitle LC_NUMERIC="C" duration="${frames}" height="${H}" out="${frames - 1}" width="${W}">${items.join('')}<startviewport rect="0,0,${W},${H}"/><endviewport rect="0,0,${W},${H}"/><background color="0,0,0,0"/></kdenlivetitle>`;
}
