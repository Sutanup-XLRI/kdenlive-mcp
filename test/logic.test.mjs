import assert from 'node:assert/strict';
import test from 'node:test';
import { EASES, animate, easeCode, sameMotion } from '../server/src/animate.mjs';
import { align, effectsOff, parseKeys, parseScene, writeScene } from '../server/src/effects.mjs';
import { readSnapshot } from '../server/src/project.mjs';
import { beat, divide, loudness, sounds } from '../server/src/listen.mjs';
import { balance, graded, lookOf } from '../server/src/match.mjs';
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

test('one change to a motion does not spoil another', () => {
  const opacity = (r) => parseKeys(r.rect).map((k) => [k.f, k.v[4]]);
  const both = animate({}, clip(), { in: 'fade', out: 'fade' });
  assert.deepEqual(opacity(both), [[50, 0], [63, 1], [136, 1], [149, 0]]);
  // a shorter entrance, and one longer than there is room for
  assert.deepEqual(opacity(animate(both, clip(), { in: 'fade', duration: 0.2 })), [[50, 0], [55, 1], [136, 1], [149, 0]]);
  assert.deepEqual(opacity(animate(both, clip(), { in: 'fade', duration: 9 }))[1][1], 1);
  assert.deepEqual(animate(both, clip(), { in: 'fade', out: 'fade' }), both);
  // a zoom and a new place leave it visible, and it still comes and goes
  const zoomed = parseKeys(animate(both, clip(), { zoom: { to: 2 } }).rect);
  assert.deepEqual(zoomed.map((k) => k.v[4]), [0, 1, 1, 0]);
  assert.ok(zoomed[2].v[2] > zoomed[1].v[2]);
  const slid = animate({}, clip(), { in: 'left+fade', out: 'bottom' });
  const moved = parseKeys(animate(slid, clip(), { rest: { x: 75, y: 25, scale: 0.5 } }).rect);
  assert.deepEqual(moved.map((k) => k.v), [[-960, 0, 960, 540, 0], [960, 0, 960, 540, 1], [960, 0, 960, 540, 1], [960, 1080, 960, 540, 1]]);
  const popped = parseKeys(animate(animate({}, clip(), { in: 'pop' }), clip(), { rest: { x: 25, y: 50, scale: 0.5 } }).rect);
  assert.deepEqual(popped[0].v, [288, 432, 384, 216, 0]);
  // what an earlier version left invisible from start to end
  assert.deepEqual(opacity(animate({ rect: '50=0 0 1920 1080 0;149=0 0 1920 1080 0' }, clip(), { in: 'fade' })), [[50, 0], [63, 1]]);
  // one frame, two frames
  assert.equal(animate({}, clip({ length: 1 }), { in: 'fade', out: 'fade' }).rect, '50=0 0 1920 1080 1');
  assert.deepEqual(opacity(animate({}, clip({ length: 2 }), { in: 'fade', out: 'fade' })), [[50, 0], [51, 1]]);
});

test('an ease has the same name everywhere', () => {
  for (const ease of EASES) {
    for (const spec of [{ in: 'left', ease }, { out: 'left', ease }, { zoom: { ease } }, { keys: [{ t: 0, ease }, { t: 1 }] }]) assert.ok(animate({}, clip(), spec).count > 1, ease);
    assert.equal(typeof easeCode(ease), 'string');
  }
  assert.throws(() => animate({}, clip(), { zoom: { ease: 'quick' } }), /Unknown ease "quick". Choose from: smooth, fast, linear/);
});

test('the same motion, told another way', () => {
  const want = animate({}, clip(), { in: 'left+fade' });
  assert.ok(sameMotion(want, want));
  assert.ok(sameMotion({ rect: want.rect.replace(';63', ';56h=-1033.8 0 1920 1080 0.4615;63'), rotation: '50=0' }, want));
  assert.ok(!sameMotion(animate({}, clip(), { in: 'fade' }), want));
  assert.ok(!sameMotion({}, want));
});

test('effect stack round trip', () => {
  const xml = '<kdenlive-scene mainClip="8">\n <clip binid="5" id="8" in="50" out="149"><effects parentIn="50"><effect id="a" in="1" out="2"><property name="x">1 &amp; 2</property><property name="e"/></effect></effects></clip></kdenlive-scene>';
  const s = parseScene(xml);
  assert.deepEqual(s, { in: 50, out: 149, effects: [{ attrs: { id: 'a', in: '1', out: '2' }, props: { x: '1 & 2', e: '' } }] });
  assert.deepEqual(parseScene(writeScene(xml, s)), s);
  const twice = parseScene('<clip in="0" out="9"><effects><effect id="qtblend"><property name="kdenlive:builtin">1</property><property name="kdenlive:builtin"/></effect></effects></clip>');
  assert.deepEqual(twice.effects[0].props, { 'kdenlive:builtin': '1' });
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
  // New keyframes, and a setting that has kept the old times without anything happening there.
  const anew = { rect: '0=0 0 9 9 0;13=0 0 9 9 1', rotation: '0', rotate_anchor: '0=0.5 0.5;5=0.5 0.5;49=0.5 0.5' };
  align(anew, [{ name: 'rect' }, { name: 'rotation' }], 0, ['rect']);
  assert.deepEqual(anew, { rect: '0=0 0 9 9 0;13=0 0 9 9 1', rotation: '0=0;13=0', rotate_anchor: '0=0.5 0.5;13=0.5 0.5' });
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

test('letters on the picture itself get a shade that sets them off', () => {
  const shade = (o) => /text-shadow:0 0 3px rgba\((\d+)/.exec(styled({ style: 'cinematic', text: 'a', ...o }, 1920, 1080, 4))?.[1];
  assert.equal(shade({}), '0');
  assert.equal(shade({ color: '#ffd23f' }), '0');
  assert.equal(shade({ color: 'rgb(20, 20, 30)' }), '255');
  assert.equal(shade({ color: '#111' }), '255');
  assert.equal(shade({ background: '#000' }), undefined);
  assert.equal(shade({ style: 'lower-third' }), undefined);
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

test('helpers at work at the same time stay in step when one of them shortens the film', async () => {
  const { current, currentTime, happened, heard, news, stand, forget } = await import('../server/src/shifts.mjs');
  forget();
  const fps = 25;
  const ed = { fps, tl: { items: [{ id: 5, start: 0, end: 125 }, { id: 20, start: 125, end: 400 }, { id: 30, track: 3, start: 0, end: 900 }] }, t: (v) => toFrames(v, fps), track: (x) => ({ id: { V1: 1, V2: 2, A2: 3 }[x] ?? assert.fail(x) }), look: (r) => (String(r).startsWith('A2') ? { track: 3, start: 0 } : null) };
  heard(''); // Claude has read the timeline and starts three helpers
  await new Promise((r) => setTimeout(r, 2));
  const cuts = stand('Cuts');
  // Cuts takes out 5-8 and then, in a second call, what is now 8-10.5. The music on A2 runs on.
  happened('Cuts', { fps, moved: [{ from: 200, by: -75, tracks: [1, 2], film: true }], split: [{ id: 5, right: 19 }, { id: 19, right: 20 }] });
  heard('Cuts', cuts);
  happened('Cuts', { fps, moved: [{ from: 262, by: -62, tracks: [1, 2], film: true }], split: [] });
  heard('Cuts', cuts);

  const base = stand('Titles');
  const f = (ops, who = 'Titles') => current(ops, ed, base, who);
  assert.deepEqual(f([{ do: 'title', text: 'x', at: 16, length: 4 }]), [{ do: 'title', text: 'x', at: '=263f', length: 4 }]);
  assert.deepEqual(f([{ do: 'place', clip: 5, at: 2 }]), [{ do: 'place', clip: 5, at: 2 }], 'before the cuts nothing moves, and a bin number is not a clip of the timeline');
  assert.equal(currentTime(6, base, 'Titles', fps), '=125f', 'what was taken out is now at the cut');
  assert.equal(currentTime('end', base, 'Titles', fps), 'end');
  assert.equal(currentTime('=400f', base, 'Titles', fps), '=400f', 'the playhead is where it is');
  assert.deepEqual(f([{ do: 'fade', clip: 'V1@16', in: 1 }]), [{ do: 'fade', clip: 'V1@=263f', in: 1 }]);
  assert.deepEqual(f([{ do: 'fade', clip: 'A2@16', in: 1 }]), [{ do: 'fade', clip: 'A2@16', in: 1 }], 'the music did not move');
  assert.deepEqual(f([{ do: 'volume', clip: 'A2@1', db: [[0, -4], [16, -14]] }])[0].db, [['0f', -4], ['263f', -14]], 'but its volume follows the film');
  assert.deepEqual(f([{ do: 'effect', clip: 5, id: 'grayscale' }]), [{ do: 'effect', clip: [5, 20], id: 'grayscale' }], 'the parts that are still there');
  assert.deepEqual(f([{ do: 'fade', clip: 19 }]), [{ do: 'fade', clip: 20 }], 'the only part that is left');
  assert.throws(() => f([{ do: 'fade', clip: 5 }]), /#5 was cut in the meantime\. Its parts: #5 0:00–0:05, #20 0:05–0:16\./);
  assert.equal(news(base, 'Titles'), 'Meanwhile Cuts moved the film: what was at 0:08 is now at 0:05, what was at 0:13.48 is now at 0:08. Your times in this call were moved along. From now on use the new ones; clips that were cut have new ids.');

  // Calls written in one go know the same; the next answer of the model knows what it was told.
  heard('Titles', base);
  assert.deepEqual(stand('Titles'), base);
  await new Promise((r) => setTimeout(r, 270));
  assert.equal(news(stand('Titles'), 'Titles'), '');
  assert.deepEqual(current([{ do: 'title', at: 16 }], ed, stand('Titles'), 'Titles'), [{ do: 'title', at: 16 }]);
  // The one who made the cuts knows them.
  assert.equal(news(cuts, 'Cuts'), '');
  assert.match(news(stand(''), ''), /^Meanwhile Cuts moved the film: [^.]*0:13\.48[^.]*\d\.$/);
  forget();
});

test('hearing: words and pauses, and the beat of music', () => {
  // Speech at 16000 samples a second: a hum with breaks, over a little noise.
  const rate = 16000;
  const said = [[0.5, 2], [2.08, 3], [4.5, 6]];
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 30;
  const pcm = Int16Array.from({ length: 7 * rate }, (_, n) => (said.some(([a, b]) => n >= a * rate && n < b * rate) ? 9000 * Math.sin(n / 9) : 0) + noise());
  const levels = loudness(pcm, rate);
  const { quiet, loud, limit } = divide(levels);
  assert.ok(quiet < limit && limit < loud, `${quiet} < ${limit} < ${loud}`);
  assert.deepEqual(sounds(levels, limit), [[44, 312], [444, 612]], 'a gap inside a word is none, and words keep a little air');
  assert.equal(divide(loudness(Int16Array.from({ length: 3 * rate }, (_, n) => 9000 * Math.sin(n / 9)), rate)).limit, null, 'a hum that never stops has no pauses');
  const cleaned = loudness(Int16Array.from(pcm, (x) => (Math.abs(x) > 15 ? x : 0)), rate); // no noise at all between the words
  assert.deepEqual(sounds(cleaned, divide(cleaned).limit), [[44, 312], [444, 612]], 'pauses in a cleaned recording');

  // Music at 12800: a drum every half second, and a softer one in between.
  const drum = (n, every, late = 0) => Math.exp(-(((n / 12800 - late) % every) + (n / 12800 < late ? every : 0)) * 30);
  const music = Int16Array.from({ length: 12800 * 12 }, (_, n) => 12000 * drum(n, 0.5) * Math.sin(n / 12) + 3000 * drum(n, 0.5, 0.25) * Math.sin(n / 3));
  const { pace, beats } = beat(music);
  assert.ok(Math.abs(pace - 120) < 1, `${pace} per minute`);
  assert.ok(beats.length > 20 && beats.slice(1).every((b) => Math.abs(b - Math.round(b * 2) / 2) < 0.03), beats.join(' '));
  assert.equal(beat(Int16Array.from({ length: 12800 * 12 }, (_, n) => 9000 * Math.sin(n / 9))), null, 'a steady tone has no beat');
});

test('matching colours: a changed picture finds its way back, another one is left mostly alone', () => {
  let seed = 7;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // A picture with a sky, a ground and somebody in it.
  const scene = () => Float32Array.from(Array.from({ length: 4000 }, () => {
    const [part, light] = [chance(), 0.75 + chance() * 0.5];
    const [r, g, b] = part < 0.3 ? [0.55, 0.65, 0.75] : part < 0.8 ? [0.35, 0.3, 0.22] : [0.6, 0.42, 0.33];
    return [r * light, g * light, b * light];
  }).flat());
  const [was, other] = [scene(), scene()];
  const camera = [{ gain: 0.8, gamma: 0.9, lift: 0.02 }, { gain: 0.9, gamma: 0.95 }, { gain: 1.2, gamma: 1.05, lift: 0.04 }];
  const px = other.map((x, n) => graded(x, camera[n % 3]));
  const { grade, sure } = balance(lookOf(px), lookOf(was));
  const back = lookOf(px, grade);
  const off = (a, b) => ['r', 'g', 'b'].flatMap((c) => a[c].map((x, n) => Math.abs(x - b[c][n]) / 27)).reduce((s, x) => s + x);
  assert.ok(off(lookOf(px), lookOf(was)) > 0.05 && off(back, lookOf(was)) < 0.015, `${off(lookOf(px), lookOf(was))} became ${off(back, lookOf(was))}`);
  assert.ok(sure > 0.9, `${sure}`);
  // A sheet of orange paper is not a grey one in bad light.
  const paper = Float32Array.from(Array.from({ length: 4000 }, () => [0.95, 0.6, 0.3].map((x) => x * (0.95 + chance() * 0.1))).flat());
  const b = balance(lookOf(paper), lookOf(was));
  assert.ok(b.sure < 0.5, `${b.sure}`);
  const now = lookOf(paper, b.grade);
  assert.ok(now.r[4] > now.g[4] * 1.25 && now.g[4] > now.b[4] * 1.4, 'it stays orange');
  assert.deepEqual(balance(lookOf(was), lookOf(was)).grade.map((g) => Object.values(g).map((x) => +x.toFixed(3))), [[0, 1, 1], [0, 1, 1], [0, 1, 1]]);
});

test('the bin: each clip once, by its own name, also with a light copy and at another speed', () => {
  const p = (o) => Object.entries(o).map(([k, v]) => `<property name="${k}">${v}</property>`).join('');
  const film = { length: 720, 'kdenlive:id': 4, 'kdenlive:originalurl': '/films/drone 4k.mp4', 'kdenlive:proxy': '/cache/ee56.mkv' };
  const xml = `<mlt><profile width="1920" height="1080" frame_rate_num="60" frame_rate_den="1"/>
<producer id="producer0" in="0" out="359">${p({ ...film, length: 360, resource: '2:/cache/ee56.mkv', mlt_service: 'timewarp' })}</producer>
<chain id="chain1" out="719">${p({ ...film, resource: '/cache/ee56.mkv', mlt_service: 'avformat-novalidate', video_index: 0, audio_index: 1 })}</chain>
<playlist id="main_bin"><entry producer="chain1" in="0" out="719"/></playlist></mlt>`;
  const { bin } = readSnapshot(xml);
  assert.deepEqual(bin.map(({ id, name, kind, length, file }) => ({ id, name, kind, length, file })), [{ id: '4', name: 'drone 4k.mp4', kind: 'video+audio', length: 720, file: '/films/drone 4k.mp4' }]);
});
