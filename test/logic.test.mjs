import assert from 'node:assert/strict';
import test from 'node:test';
import { animate } from '../server/src/animate.mjs';
import { align, effectsOff, parseKeys, parseScene, writeScene } from '../server/src/effects.mjs';
import { above, complete } from '../server/src/room.mjs';
import { STYLE_NAMES, lengthOf, styled } from '../server/src/styles.mjs';
import { fmt, stretch, toFrames } from '../server/src/time.mjs';
import { titleXml } from '../server/src/title.mjs';
import { written } from '../server/src/written.mjs';

const clip = (o = {}) => ({ in: 50, length: 100, W: 1920, H: 1080, frames: (t) => toFrames(t, 25), asSeconds: (f) => f / 25, ...o });

test('times', () => {
  for (const [v, f] of [[4, 100], ['4', 100], ['0:04', 100], ['1:02.5', 1563], ['0:47:50', 71750], ['00:00:04:12', 112], ['120f', 120], ['-0:02', -50]]) assert.equal(toFrames(v, 25), f, String(v));
  assert.throws(() => toFrames('soon', 25));
  assert.equal(fmt(1563, 25), '1:02.52');
  assert.equal(fmt(71750, 25), '47:50');
  assert.equal(fmt(150000, 25), '1:40:00');
  // every frame survives being printed and read back
  for (const fps of [23.976, 25, 29.97, 50, 60]) for (let f = 0; f < 20000; f += 7) assert.equal(toFrames(fmt(f, fps), fps), f, `${f}@${fps}`);
});

test('slide in and fade out keep the resting place', () => {
  const r = animate({}, clip(), { in: 'left', out: 'fade', duration: 1 });
  assert.equal(r.rect, '50h=-1920 0 1920 1080 1;75=0 0 1920 1080 1;124g=0 0 1920 1080 1;149=0 0 1920 1080 0');
  assert.equal(r.rotation, '50h=0;75=0;124g=0;149=0');
});

test('an entrance respects picture-in-picture', () => {
  const pip = animate({}, clip(), { rest: { x: 80, y: 20, scale: 0.25 } });
  assert.equal(pip.rect, '50=1296 81 480 270 1');
  const r = animate(pip, clip(), { in: 'right', ease: 'bounce' });
  assert.equal(r.rect, '50C=1920 81 480 270 1;63=1296 81 480 270 1');
});

test('zoom towards a point, then leave', () => {
  const r = animate({}, clip(), { zoom: { from: 1, to: 2, x: 0, y: 0 } });
  assert.equal(r.rect, '50=0 0 1920 1080 1;149=0 0 3840 2160 1');
  const both = animate(r, clip(), { out: 'fade', out_duration: 1 });
  assert.equal(parseKeys(both.rect).at(-1).v[4], 0);
  assert.equal(parseKeys(both.rect)[0].f, 50);
});

test('free keys carry unset values on', () => {
  const r = animate({}, clip(), { keys: [{ t: 0, x: -200 }, { t: 1, x: 0, rotate: 90, ease: 'spring' }, { t: 2, scale: 0.5 }] });
  assert.equal(r.rect, '50$=-200 0 1920 1080 1;75z=0 0 1920 1080 1;100$=480 270 960 540 1');
  assert.equal(r.rotation, '50$=0;75z=90;100$=90');
});

test('keys never leave the clip', () => {
  const r = animate({}, clip({ length: 5 }), { in: 'pop', out: 'left', duration: 3 });
  for (const k of parseKeys(r.rect)) assert.ok(k.f >= 50 && k.f <= 54);
  const f = parseKeys(r.rect).map((k) => k.f);
  assert.deepEqual(f, [...new Set(f)].sort((a, b) => a - b));
  assert.throws(() => animate({}, clip(), { in: 'sideways' }), /Unknown move/);
});

test('effect stack round trip', () => {
  const xml = '<kdenlive-scene mainClip="8">\n <clip binid="5" id="8" in="50" out="149"><effects parentIn="50"><effect id="a" in="1" out="2"><property name="x">1 &amp; 2</property><property name="e"/></effect></effects></clip></kdenlive-scene>';
  const s = parseScene(xml);
  assert.deepEqual(s, { in: 50, out: 149, effects: [{ attrs: { id: 'a', in: '1', out: '2' }, props: { x: '1 & 2', e: '' } }] });
  assert.deepEqual(parseScene(writeScene(xml, s)), s);
  const none = parseScene(xml.replace(/<effects[\s\S]*<\/effects>/, '<effects parentIn="50"/>'));
  assert.deepEqual(none.effects, []);
});

test('title text is escaped', () => {
  const x = titleXml({ text: 'Tom & "Jerry" <3\nline two' }, { W: 1920, H: 1080, frames: 100 });
  assert.match(x, /Tom &amp; &quot;Jerry&quot; &lt;3\nline two/);
  assert.throws(() => titleXml({ text: 'x', color: 'reddish' }, { W: 1, H: 1, frames: 1 }), /not a colour/);
});

test('switched-off effects are found in the project file', () => {
  const f = (id, off) => `<filter id="f"><property name="kdenlive_id">${id}</property>${off === null ? '' : `<property name="disable">${off}</property>`}</filter>`;
  const entry = (a, b, ...fx) => `<entry in="${a}" out="${b}" producer="p"><property name="kdenlive:id">4</property>${fx.join('')}</entry>`;
  const xml = `<playlist id="1"><blank length="00:00:01.000"/>${entry('00:00:00.000', '00:00:01.960', f('blur', 1), f('grey', null))}${entry('00:00:00.000', '00:00:01.960', f('blur', null), f('grey', 1))}</playlist>`;
  const at = (start) => effectsOff(xml, 25, { start, duration: 50, binId: 4, ids: ['blur', 'grey'] });
  assert.deepEqual(at(25), [true, false]);
  assert.deepEqual(at(75), [false, true]);
  assert.equal(at(30), null);
  assert.equal(effectsOff(xml + xml.replace('>1<', '>0<'), 25, { start: 25, duration: 50, binId: 4, ids: ['blur', 'grey'] }), null);
});

test('the keyframes of one effect line up', () => {
  const props = { rect: '0=0 0 100 100 1;10$=50 0 100 100 1;20=50 0 100 100 0', rotation: '0', name: '0=a', level: '5|=1;20=3' };
  align(props, [{ name: 'rect' }, { name: 'rotation' }, { name: 'rotate_anchor', fallback: '0.5 0.5' }, { name: 'name' }, { name: 'level' }, { name: 'gone' }], 0);
  assert.equal(props.rotation, '0=0;5=0;10=0;20=0');
  assert.equal(props.rotate_anchor, '0=0.5 0.5;5=0.5 0.5;10=0.5 0.5;20=0.5 0.5');
  assert.equal(props.rect, '0=0 0 100 100 1;5=25 0 100 100 1;10$=50 0 100 100 1;20=50 0 100 100 0');
  assert.equal(props.level, '0=1;5|=1;10|=1;20=3');
  assert.equal(props.name, '0=a');
  assert.ok(!('gone' in props));
  const still = { rect: '0=0 0 100 100 1', rotation: '0' };
  align(still, [{ name: 'rect' }, { name: 'rotation' }], 0);
  assert.deepEqual(still, { rect: '0=0 0 100 100 1', rotation: '0' });
});

test('a call is understood while it is still being written', () => {
  const whole = { label: 'a "b" [c', n: 12.5, ops: [{ do: 'cut', at: [1, 2, { x: ']' }] }, { do: 'title', text: 'he said \\"hi\\" {' }, 7], on: true, last: 'x' };
  const text = JSON.stringify(whole);
  let seen = 0;
  for (let n = 0; n <= text.length; n++) {
    const now = written(text.slice(0, n));
    assert.ok((now.ops?.length ?? 0) >= seen);
    seen = now.ops?.length ?? 0;
    for (const [k, v] of Object.entries(now)) assert.deepEqual(v, k === 'ops' ? whole.ops.slice(0, seen) : whole[k]);
  }
  assert.deepEqual(written(text), whole);
});

test('where a helper is going to work', () => {
  assert.deepEqual(stretch('tighten 0:10-0:40', 25), { from: 250, to: 1000 });
  assert.deepEqual(stretch('0:10.5 – 1:20 on V2', 25), { from: 263, to: 2000 });
  assert.deepEqual(stretch('fade 3s to 5s', 25), { from: 75, to: 125 });
  assert.equal(stretch('two of 3-4 clips', 25), null);
  assert.equal(stretch('make 2 titles', 25), null);
});

test('every ready-made style makes a page, and text cannot break out of it', () => {
  for (const style of STYLE_NAMES) {
    const a = { style, text: style === 'counter' ? '\u20b912,50,000 <b>' : '<script>alert(1)</script> | চিত্ত বিনিময়', sub: '"><img>', items: ['<i>Kolkata</i>: 82%', 'Dhaka: 74%'], x: 20, y: 30 };
    for (const [W, H] of [[1920, 1080], [1080, 1920]]) {
      const page = styled(a, W, H, lengthOf(a));
      assert.doesNotMatch(page, /<script>alert|<img|<i>|undefined|NaN/, style);
      assert.match(page, new RegExp(`width:${W}px;height:${H}px`));
    }
  }
  assert.throws(() => styled({ style: 'cinematic' }, 1920, 1080, 4), /needs text/);
  assert.throws(() => styled({ style: 'waves', text: 'a' }, 1920, 1080, 4), /There is no style "waves"/);
  assert.doesNotMatch(styled({ style: 'rise', text: 'a', color: 'red;}</style>', font: 'x"}</style>' }, 1920, 1080, 4), /red;|x"}/);
});

test('numbers count up in the way they are written', () => {
  const js = (text) => /minimumFractionDigits:(\d),.*?useGrouping:(\w+).*?F\.format\(([\d.]+)\*/.exec(styled({ style: 'counter', text }, 1920, 1080, 4)).slice(1);
  assert.deepEqual(js('12,500'), ['0', 'true', '12500']);
  assert.deepEqual(js('\u20b912,50,000'), ['0', 'true', '1250000']);
  assert.deepEqual(js('98.6%'), ['1', 'false', '98.6']);
  assert.deepEqual(js('1974'), ['0', 'false', '1974']);
});

test('only a background that covers everything counts as solid', () => {
  const solid = (background) => /background-color:#000/.test(styled({ style: 'rise', text: 'a', background }, 1920, 1080, 4));
  assert.equal(solid('linear-gradient(#123, #456789)'), true);
  assert.equal(solid('linear-gradient(transparent, #000)'), false);
  assert.equal(solid('linear-gradient(rgba(0,0,0,.5), #000)'), false);
  assert.equal(solid('linear-gradient(#0008, #000)'), false);
});

test('titles and graphics go on the lowest free track above the footage', () => {
  const t = (id, ...items) => ({ id, audio: false, locked: false, items: items.map(([start, end]) => ({ start, end })) });
  const tl = { tracks: [t(3), t(2, [100, 200]), t(1, [0, 900]), { id: 9, audio: true, items: [] }] };
  assert.equal(above(tl, 0, 100).id, 2);
  assert.equal(above(tl, 150, 250).id, 3);
  tl.tracks[0].locked = true;
  assert.equal(above(tl, 150, 250), undefined);
  // A sweep has its middle on the cut that it hides.
  assert.deepEqual(complete({ style: 'sweep', at: 10 }, 25), { style: 'sweep', duration: 1, at: '238f' });
  assert.equal(complete({ html: '<p>', at: 1 }, 25).duration, 4);
});
