// Checks the whole chain against a real, running Kdenlive with an EMPTY, unsaved project:
//   node test/live.mjs [edits|pictures|window|pc] [part of a check's name]
// It makes its own test clips, and refuses to touch a project that has anything in it.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = spawn(process.execPath, [process.env.KDENLIVE_MCP_SERVER || path.join(here, '../server/dist/index.mjs')], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
let buf = '';
let next = 0;
server.stdout.on('data', (d) => {
  buf += d;
  for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
    const r = JSON.parse(buf.slice(0, n));
    waiting.get(r.id)?.(r);
  }
});
const rq = (method, params) => new Promise((r) => (waiting.set(++next, r), server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: next, method, params }) + '\n')));
async function tool(name, args) {
  const r = await rq('tools/call', { name, arguments: args });
  const c = r.result?.content ?? [];
  return { ok: !!r.result && !r.result.isError, text: c.filter((x) => x.type === 'text').map((x) => x.text).join('\n') || JSON.stringify(r.error ?? ''), image: c.find((x) => x.type === 'image') };
}
let passed = 0;
const failed = [];
async function check(name, f) {
  if (process.argv[3] && !name.includes(process.argv[3])) return;
  const t = Date.now();
  try {
    await f();
    passed++;
    console.log(`ok   ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    failed.push(name);
    console.log(`FAIL ${name}: ${e.message.slice(0, 700)}`);
  }
}
const good = async (name, args, ...wants) => {
  const r = await tool(name, args);
  assert.ok(r.ok, r.text);
  for (const w of wants) assert.match(r.text, w);
  return r;
};
const bad = async (name, args, want) => {
  const r = await tool(name, args);
  assert.ok(!r.ok, `should have been refused: ${r.text}`);
  assert.match(r.text, want);
};
const edit = (label, ...ops) => ({ label, ops });
const state = async () => (await good('timeline', {})).text.split('\nBin:')[0].replace(' (unsaved changes)', '').replace(/\nThe user's playhead.*/, '');

const part = process.argv[2] || 'all';
await rq('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'live-test', version: '1' } });
await good('kdenlive', { do: 'open' }); // goes past a notice about an update or a crash
const first = await good('timeline', {}, /Untitled/);
assert.ok(!first.text.includes('#') && /Bin: empty/.test(first.text), 'Open an empty project first; this test does not touch anything else.');
const info = await good('kdenlive', { do: 'status' });
console.log(info.text.split('\n')[0]);

const dir = path.join(os.homedir(), '.kdenlive-claude', 'test-media');
fs.mkdirSync(dir, { recursive: true });
const inst = path.join(os.homedir(), '.kdenlive-claude', 'instances');
const exe = JSON.parse(fs.readFileSync(path.join(inst, fs.readdirSync(inst)[0]), 'utf8')).exe;
const ffmpeg = path.join(path.dirname(exe), process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const make = (name, args) => {
  const f = path.join(dir, name);
  if (!fs.existsSync(f)) execFileSync(ffmpeg, ['-v', 'error', '-y', ...args, f]);
  return f;
};
const h264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'];
const one = make('interview one.mp4', ['-f', 'lavfi', '-i', 'color=0x2040a0:s=1280x720:r=25:d=20', '-f', 'lavfi', '-i', 'sine=440:d=20', ...h264]);
const two = make('b-roll.mp4', ['-f', 'lavfi', '-i', 'color=0x20a040:s=1280x720:r=25:d=12', '-f', 'lavfi', '-i', 'sine=660:d=12', ...h264]);
const music = make('music.mp3', ['-f', 'lavfi', '-i', 'sine=220:d=30', '-c:a', 'libmp3lame']);

await good('edit', edit('place', { do: 'place', file: one, track: 'V1', at: 0 }, { do: 'place', file: two, track: 'V2', at: 5, in: 2, length: 4, only: 'video' }, { do: 'place', file: music, track: 'A2', at: 0, length: 20 }), /V1 interview one\.mp4 0:00–0:20 \+A1/, /V2 b-roll\.mp4 0:05–0:09 from 0:02/, /A2 music\.mp3 0:00–0:20/);

if (part === 'all' || part === 'edits') {
  await check('many clips at once, while the project is being read', async () => {
    const files = Array.from({ length: 8 }, (_, n) => path.join(dir, `many ${n + 1}.mp4`));
    for (const f of files) fs.copyFileSync(two, f);
    // Kdenlive freezes if it saves while it is reading a clip, and reading the project means saving a copy.
    const all = await Promise.all([tool('kdenlive', { do: 'import', files }), ...Array.from({ length: 6 }, () => tool('timeline', {}))]);
    for (const r of all) assert.ok(r.ok, r.text);
    assert.equal(all[0].text.match(/many \d\.mp4 \(video\+audio, 0:12\)/g).length, 8);
    await bad('edit', edit('x', { do: 'place', file: path.join(dir, 'not there.mp4'), at: 40 }), /There is no file/);
    fs.writeFileSync(path.join(dir, 'broken.mp4'), 'this is not a film');
    await bad('kdenlive', { do: 'import', files: [path.join(dir, 'broken.mp4')] }, /did not take in broken\.mp4/);
  });
  await check('a failing list of edits changes nothing', async () => {
    const before = await state();
    await bad('edit', edit('x', { do: 'delete', clip: 'V2@6' }, { do: 'cut', at: 3 }, { do: 'move', clip: 'V1@1', by: -10 }), /Op 3 \(move\).*unchanged/s);
    assert.equal(await state(), before);
  });
  await check('a failed edit leaves nothing in the bin', async () => {
    const before = (await good('timeline', {})).text;
    const titles = path.join(os.homedir(), 'Videos', 'Kdenlive Claude', 'titles');
    const files = () => (fs.existsSync(titles) ? fs.readdirSync(titles).length : 0);
    const had = files();
    fs.copyFileSync(two, path.join(dir, 'left over.mp4'));
    await bad('edit', edit('x', { do: 'title', text: '3', at: 1, track: 'V1' }), /unchanged/);
    await bad('edit', edit('x', { do: 'title', text: '2', at: 30 }, { do: 'title', text: 'Two', at: 40, track: 'V2' }, { do: 'animate', clip: 'last', in: 'fade', ease: 'quick' }), /Unknown ease "quick"/);
    await bad('edit', edit('x', { do: 'place', file: path.join(dir, 'left over.mp4'), track: 'V1', at: 2 }), /unchanged/);
    await bad('edit', edit('x', { do: 'title', text: 'x', at: 30, font: 'No Such Font Medium' }), /has no font/);
    assert.equal((await good('timeline', {})).text, before);
    assert.equal(files(), had);
  });
  await check('titles animated again and again', async () => {
    const before = await state();
    for (const length of [0.04, 0.1, 0.3, 0.7, 1.3, 2]) await good('edit', edit('short', { do: 'title', text: `L ${length}`, at: 30, track: 'V2', length, animate: { in: 'fade', out: 'fade' } }, { do: 'delete', clips: ['last'] }));
    const r = await good('edit', edit('title', { do: 'title', text: 'Again', at: 30, track: 'V2', length: 2 }));
    const clip = r.text.match(/#(\d+)/)[1];
    for (const a of [{ in: 'fade' }, { in: 'bottom+fade', ease: 'fast' }, { out: 'fade' }, { in: 'fade', duration: 0.2 }, { in: 'pop' }, { in: 'fade', duration: 3 }, { zoom: { to: 1.2, ease: 'smooth' } }, { in: 'fade', out: 'fade' }, { keys: [{ t: 0, x: -300, ease: 'fast' }, { t: 1, x: 0 }] }, { in: 'left', ease: 'in' }]) await good('edit', edit('again', { do: 'animate', clip, ...a }));
    // The user looks at it, which is when Kdenlive gives a clip its built-in effects.
    await good('advanced', { do: 'call', object: 'model', name: 'requestAddToSelection', args: [+clip, true, true] });
    await new Promise((r) => setTimeout(r, 700));
    for (const a of [{ in: 'fade' }, { out: 'fade' }, { zoom: { to: 1.3 } }, { in: 'right+fade', out: 'fade', duration: 0.4 }]) await good('edit', edit('again', { do: 'animate', clip, ...a }));
    await good('edit', edit('place', { do: 'transform', clip, x: 30, y: 30, scale: 0.5 }));
    const seen = (await good('timeline', { from: 29, to: 33, bin: false })).text;
    assert.equal(seen.match(/qtblend|Transform/g)?.length ?? 1, 1, seen);
    await good('advanced', { do: 'call', object: 'model', name: 'requestClearSelection', args: [false] });
    await good('kdenlive', { do: 'undo', steps: 22 });
    assert.equal(await state(), before);
  });
  await check('helpers stay in step when one of them shortens the film', async () => {
    const before = await state();
    const [, clip] = before.match(/#(\d+) interview one/);
    const as = (agent, ...ops) => ({ agent, ...edit(ops[0].do, ...ops) });
    await good('edit', as('Cuts', { do: 'remove', from: 2, to: 4, keep: 'A2' }), /A2 runs on/, /Now:\nV2: ?\n? .*b-roll\.mp4 0:03–0:07/);
    // The others were told their times before that.
    await good('edit', as('Titles', { do: 'title', text: 'Harbour', at: 12, length: 3 }), /0:10–0:13/, /what was at 0:04 is now at 0:02/);
    await good('edit', as('Sound', { do: 'volume', clip: 'A2@1', db: [[0, 0], [12, -12]] }), /level=0=0;250=-12/);
    await good('edit', as('Colour', { do: 'effect', clip, id: 'greyscale' }), new RegExp(`greyscale on V1#${clip}:.*greyscale on V1#\\d+:`, 's'));
    await bad('edit', as('Motion', { do: 'animate', clip, in: 'left' }), /was cut in the meantime\. Its parts: #\d+ 0:00–0:02, #\d+ 0:02–0:18/);
    assert.match(await state(), /A2:\n  #\d+ music\.mp3 0:00–0:20/);
    await good('kdenlive', { do: 'undo', steps: 4 });
    assert.equal(await state(), before);
    await bad('edit', edit('x', { do: 'remove', from: 2, to: 4, keep: 'A1' }), /A1 cannot stay as it is.*unchanged/s);
    await new Promise((r) => setTimeout(r, 300)); // calls right after each other count as written in one go
  });
  await check('by ear: pauses, music under a voice, the beat', async () => {
    const before = await state();
    const words = [[1, 3], [4.2, 6], [6.3, 9]].map(([a, b]) => `between(t,${a},${b})`).join('+');
    const talk = make('talk.mp4', ['-f', 'lavfi', '-i', 'color=0xa06020:s=1280x720:r=25:d=10', '-f', 'lavfi', '-i', `aevalsrc=exprs='0.4*sin(1400*t)*(${words})+0.002*(random(0)-0.5)':s=48000:d=10`, ...h264]);
    const drums = make('drums.wav', ['-f', 'lavfi', '-i', "aevalsrc=exprs='0.6*sin(1100*t)*exp(-20*mod(t,0.5))':s=48000:d=12"]);
    await good('edit', edit('place', { do: 'place', file: talk, track: 'V1', at: 24 }, { do: 'place', clip: 'music.mp3', track: 'A2', at: 24, in: 5, length: 10 }, { do: 'place', file: drums, track: 'A2', at: 40 }));
    await good('listen', { from: 24, to: 34 }, /A1: #\d+ talk\.mp4 .*, quiet -\d+ dB\n  pauses: 0:24–0:24\.9\d, 0:27\.1\d–0:28\.1\d, 0:33\.1\d–0:34 \(3, together 2\.\d s\)/, /A2: #\d+ music\.mp3 .*never quiet/);
    await good('listen', { from: 40, track: 'A2', beats: true }, /beat of drums\.wav: (119\.\d|120\.\d) per minute: .*0:42(\.0[1-4])?, 0:42\.5\d?,/);
    const r = await good('edit', edit('tighten', { do: 'remove', pauses: 0.5, from: 24, to: 34, keep: 'A2' }, { do: 'duck', track: 'A2', under: 'A1' }), /took out 3 pauses, 2\.\d s together and closed the gap; A2 runs on: 0:24–0:24\.8/, /music\.mp3: 0 dB, and -12 dB while somebody talks: 0:24\.\d+–0:31\.\d+/, /drums\.wav: nobody talks there/);
    assert.match(await state(), /talk\.mp4 0:24–0:26\.\d+ .*\n.*talk\.mp4 0:26\.\d+–0:31\.\d+ [^]*music\.mp3 0:24–0:34/, r.text);
    await bad('edit', edit('x', { do: 'remove', pauses: 0.5, to: 20 }), /no pause .*interview one\.mp4 on A1.* is never quiet.*unchanged/s);
    await good('kdenlive', { do: 'undo', steps: 2 });
    assert.equal(await state(), before);
  });
  await check('one undo takes back a whole edit, redo brings it back', async () => {
    const before = await state();
    await good('edit', edit('several', { do: 'remove', from: 6, to: 8 }, { do: 'cut', at: 3 }, { do: 'marker', at: 2, text: 'Beat' }));
    const after = await state();
    assert.notEqual(after, before);
    assert.match(after, /Markers: 0:02 "Beat"/);
    await good('kdenlive', { do: 'undo' }, /Undid: Claude: several/);
    assert.equal(await state(), before);
    await good('kdenlive', { do: 'redo' });
    assert.match(await state(), /length 0:18/);
    await good('kdenlive', { do: 'undo' });
  });
  await check('a file that an edit brought in goes along with it', async () => {
    const before = await state();
    const [a, b] = ['first.mp4', 'second.mp4'].map((n) => (fs.copyFileSync(two, path.join(dir, n)), path.join(dir, n)));
    await good('edit', edit('first', { do: 'place', file: a, track: 'V2', at: 30, length: 2 }));
    await good('edit', edit('second', { do: 'place', file: b, track: 'V2', at: 34, length: 2 }));
    await good('kdenlive', { do: 'undo', steps: 2 }, /^Undid: Claude: second, Claude: first$/);
    assert.equal(await state(), before);
    assert.doesNotMatch((await good('timeline', {})).text, /first\.mp4|second\.mp4/);
    await good('kdenlive', { do: 'redo' }, /^Redid: Claude: first$/);
    assert.match(await state(), /V2 .*first\.mp4|first\.mp4 0:30/);
    await good('kdenlive', { do: 'undo' }, /^Undid: Claude: first$/);
  });
  await check('cut, ripple trim, cross-fade', async () => {
    await good('edit', edit('mix', { do: 'cut', at: 10 }, { do: 'trim', clip: 'V1@11', start: 11, ripple: true }, { do: 'crossfade', clip: 'V1@11' }), /crossfade 0:01/);
    await bad('edit', edit('x', { do: 'move', clip: 'V1@1', at: 3 }), /cross-fade|cannot move/);
    await good('edit', edit('unmix', { do: 'crossfade', clip: 'V1@12', length: 0 }), /removed the cross-fade/);
  });
  await check('speed, gap and slip', async () => {
    await good('edit', edit('speed', { do: 'cut', at: 12, track: 'V1' }, { do: 'gap', at: 12, length: 10 }, { do: 'speed', clip: 'V1@11.9', percent: 50 }), /0:10–0:14 .*speed 50%/);
    await good('edit', edit('slip', { do: 'slip', clip: 'V2@6', by: 1 }), /0:05–0:09 from 0:03/);
    await bad('edit', edit('x', { do: 'speed', clip: 'V1@1', percent: 10 }), /not enough room/);
  });
  await check('fades and sound level', () => good('edit', edit('fade', { do: 'fade', clip: 'V1@1', in: 1, out: 0.4 }, { do: 'volume', clip: 'V1@1', db: -6 }, { do: 'volume', clip: 'A2@3', db: [[0, -30], [2, -12]] }), /fade-in 0:01 fade-out 0:00\.4/, /volume on A1#\d+: level=0=-6/, /level=0=-30;50=-12/));
  await check('fades can be changed and removed', () => good('edit', edit('fade', { do: 'fade', clip: 'V1@1', in: 0.2, out: 0 }), /fade-in 0:00\.2 (?!fade-out)/));
  await check('effects with keyframes; unknown ones are refused, not passed on', async () => {
    await good('edit', edit('fx', { do: 'effect', clip: 'V1@1', id: 'avfilter.gblur', set: { 'av.sigma': [[0, 40], [2, 0]] } }), /av\.sigma=0=40;50=0/);
    await bad('edit', edit('x', { do: 'effect', clip: 'V1@1', id: 'no.such.effect' }), /no effect/);
    await bad('edit', edit('x', { do: 'effect', clip: 'V1@1', id: 'avfilter.gblur', set: { strength: 1 } }), /no setting "strength"/);
    await good('edit', edit('fx off', { do: 'effect', clip: 'V1@1', id: 'avfilter.gblur', on: false }), /avfilter\.gblur .*\(off\)/);
    await good('edit', edit('fx 2', { do: 'effect', clip: 'V1@1', id: 'greyscale' }));
    await good('edit', edit('fx 3', { do: 'transform', clip: 'V1@1', scale: 0.9 }));
    await good('edit', edit('still off', { do: 'effect', clip: 'V1@1', id: 'avfilter.gblur', set: { 'av.steps': 2 } }), /av\.steps=2.*\(off\)/);
    await good('edit', edit('fx on', { do: 'effect', clip: 'V1@1', id: 'avfilter.gblur', on: true }), /av\.steps=2(?!.*\(off\))/);
    await good('edit', edit('fx gone', { do: 'effect', clip: 'V1@1', id: 'avfilter.gblur', remove: true }), /removed/);
    await good('kdenlive', { do: 'find', text: 'avfilter.gblur' }, /av\.sigma .*keyframes ok/);
  });
  await check('colour wheels, and matching the colours of clips', async () => {
    const before = await state();
    const shot = (name, more) => make(name, ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=25:d=4', '-vf', `eq=saturation=0.4${more}`, '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']);
    await good('edit', edit('place', { do: 'place', file: shot('good.mp4', ''), track: 'V1', at: 60 }, { do: 'place', file: shot('dark and blue.mp4', ':brightness=-0.15,colorbalance=bm=.2'), track: 'V1', at: 64 }));
    await good('edit', edit('wheels', { do: 'effect', clip: 'V1@61', id: 'lift_gamma_gain', set: { gain_r: 1.5, gamma_b: 0.9 } }), /gain_r=0=1\.5/, /gamma_b=0=0\.9/);
    await good('kdenlive', { do: 'undo' });
    await good('edit', edit('match', { do: 'match', track: 'V1', like: 'V1@61' }), /dark and blue\.mp4 like #\d+: brighter by \d+.*less blue by \d+.*gain 1\./);
    await bad('edit', edit('x', { do: 'match', clip: 'V2@6', like: 'A2@1' }), /has no picture.*unchanged/s);
    await good('kdenlive', { do: 'undo', steps: 2 });
    assert.equal(await state(), before);
  });
  await check('tracks: add, name, hide, mute, lock', async () => {
    await good('edit', edit('track', { do: 'add_track', kind: 'video', name: 'Graphics' }, { do: 'place', clip: 'b-roll.mp4', track: 'Graphics', at: 1, length: 2, only: 'video' }), /added track V3 "Graphics"/);
    await good('edit', edit('track', { do: 'track', track: 'A2', name: 'Music', off: true }, { do: 'track', track: 'V3', off: true, lock: true }), /A2 "Music" muted/, /V3 "Graphics" locked hidden/);
    await bad('edit', edit('x', { do: 'delete', clip: 'V3@1.5' }), /locked/);
    await good('edit', edit('track', { do: 'track', track: 'A2', off: false }, { do: 'track', track: 'V3', off: false, lock: false }));
  });
  await check('push and replace make room', async () => {
    await good('edit', edit('push', { do: 'place', clip: 'b-roll.mp4', track: 'V1', at: 2, in: 0, length: 1, room: 'push' }), /V1 b-roll\.mp4 0:02–0:03/);
    await good('edit', edit('replace', { do: 'place', clip: 'b-roll.mp4', track: 'V1', at: 4, in: 0, length: 1, room: 'replace', only: 'video' }), /V1 b-roll\.mp4 0:04–0:05/);
    await bad('edit', edit('x', { do: 'place', clip: 'interview one.mp4', track: 'V1', at: 1 }), /does not fit/);
  });
  await check('on/off and markers', async () => {
    await good('edit', edit('misc', { do: 'enable', clip: 'V1@1', on: false }, { do: 'marker', at: 1, text: 'A' }, { do: 'marker', at: 1, delete: true }), /is off/, /deleted the marker/);
    assert.match(await state(), /V1:\n  #\d+ interview one\.mp4 0:00–0:02 .*\(off\)/);
    await good('edit', edit('on', { do: 'enable', clip: 'V1@1', on: true }, { do: 'enable', clip: 'A1@1', on: false }));
    const s = await state();
    assert.doesNotMatch(s, /V1:\n  #\d+ [^\n]*\(off\)/);
    assert.match(s, /A1:[^]*?0:00–0:02 .*\(off\)/);
  });
  await check('three agents at once', async () => {
    const r = await Promise.all(['One', 'Two', 'Three'].map((agent, n) => tool('edit', { agent, label: `job ${n}`, ops: [{ do: 'marker', at: 20 + n, text: agent }] })));
    for (const x of r) assert.ok(x.ok, x.text);
    await good('kdenlive', { do: 'status' }, /Claude \(One\): job 0/, /Claude \(Two\): job 1/, /Claude \(Three\): job 2/);
  });
  await check('the playhead and the selected clip', async () => {
    await good('kdenlive', { do: 'goto', at: 2 });
    const id = +(await good('timeline', { bin: false })).text.match(/V2[^\n]*\n\s*#(\d+)/)[1];
    await good('advanced', { do: 'call', object: 'model', name: 'requestAddToSelection', args: [id, true, true] });
    await good('timeline', {}, /playhead is at 0:02, selected: #\d+ [^,\n]+, in\/out zone/);
    await good('edit', edit('here', { do: 'marker', at: 'playhead', text: 'here' }, { do: 'animate', clip: 'selected', in: 'fade' }), /marker "here" at 0:02/, new RegExp(`animated #${id} `));
  });
  await check('undoing everything gives back the start', async () => {
    await good('kdenlive', { do: 'undo', steps: 200 });
    assert.ok(!(await state()).includes('#'));
  });
}
if (part === 'all' || part === 'pictures') {
  const pixel = async (at, x, y) => {
    const r = await good('look', { at: [at], width: 640 });
    const f = path.join(dir, 'look.jpg');
    fs.writeFileSync(f, Buffer.from(r.image.data, 'base64'));
    return [...execFileSync(ffmpeg, ['-v', 'error', '-i', f, '-vf', `format=rgb24,crop=4:4:${x}:${y}`, '-f', 'rawvideo', '-']).subarray(0, 3)];
  };
  const like = (a, b) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 40), `${a} is not like ${b}`);
  const blue = [32, 64, 160];
  const green = [32, 160, 64];
  await check('native motion shows in the picture', async () => {
    await good('edit', edit('pip', { do: 'transform', clip: 'V2@6', scale: 0.5, x: 75, y: 25 }, { do: 'animate', clip: 'V2@6', in: 'right', duration: 1, ease: 'linear' }), /2 Kdenlive keyframes/);
    like(await pixel(7, 480, 90), green);
    like(await pixel(7, 160, 270), blue);
    like(await pixel(5, 480, 90), blue); // still outside the frame
    like(await pixel(7, 2, 180), blue); // no bars at the sides
    like(await pixel(7, 636, 300), blue);
  });
  await check('a title is drawn and stays editable', async () => {
    await good('edit', edit('title', { do: 'title', text: 'Tom & "Jerry"', at: 1, length: 3, position: 'center', box: '#ff0000' }), /V2 Tom Jerry/);
    like(await pixel(2, 20, 180), [255, 0, 0]);
  });
  await check('a rendered graphic lands with transparency', async () => {
    await good('graphic', { html: '<div style="position:absolute;left:0;top:0;width:960px;height:1080px;background:#ff8000;animation:a 1s linear"></div><style>@keyframes a{from{transform:translateX(-960px)}}</style>', duration: 2, at: 12, track: 'V2', name: 'half' }, /V2 half.*\.mov 0:12–0:14/);
    like(await pixel(13.5, 100, 100), [255, 128, 0]);
    like(await pixel(13.5, 500, 100), blue);
    like(await pixel(12, 100, 100), blue);
  });
  await check('render a section', async () => {
    const r = await good('kdenlive', { do: 'render', from: 5, to: 6, height: 360 }, /Rendered 0:05–0:06/);
    assert.ok(fs.statSync(r.text.match(/ to (.*\.mp4) \(/)[1]).size > 1000);
  });
  await check('window picture', async () => assert.ok((await good('look', { window: true })).image));
}
// What lies on the computers of people: films from phones, long recordings, names in any script.
if (part === 'all' || part === 'pc') {
  await check('films from a phone: upright, uneven frame rate, 10 bit', async () => {
    const flat = make('flat.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=6', '-f', 'lavfi', '-i', 'sine=500:d=6', ...h264]);
    const upright = make('PXL_20261224_upright.mp4', ['-display_rotation', '90', '-i', flat, '-c', 'copy']);
    const uneven = make('VID-20261224-WA0007.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=720x1280:r=30:d=8', '-f', 'lavfi', '-i', 'sine=500:d=8', '-vf', "select='gt(mod(n,7),2)+lt(n,60)'", '-fps_mode', 'vfr', ...h264]);
    const deep = make('IMG_4711.MOV', ['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=60000/1001:d=5', '-f', 'lavfi', '-i', 'sine=500:d=5', '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1', '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc', '-c:a', 'aac', '-shortest']);
    await good('edit', edit('phone', { do: 'place', file: upright, track: 'V1', at: 30 }, { do: 'place', file: uneven, track: 'V1', at: 36 }, { do: 'place', file: deep, track: 'V1', at: 44 }), /PXL_20261224_upright\.mp4 0:30–0:36/, /WA0007\.mp4 0:36–0:4[34]/, /IMG_4711\.MOV 0:44–0:49/);
    assert.ok((await good('look', { at: [31, 38, 46] })).image);
    await good('listen', { from: 36, to: 43 }, /dB|LUFS/);
  });
  await check('names in Bengali, with signs and spaces', async () => {
    const names = ['চিত্ত বিনিময় ১ (final).mp4', '100% done #2 & more.mp4', 'it’s “mine”; a+b=c.mp4', 'ends with a dot..mp4'];
    for (const n of names) fs.copyFileSync(two, path.join(dir, n));
    await good('edit', edit('names', ...names.map((n, i) => ({ do: 'place', file: path.join(dir, n), track: 'V2', at: 60 + 2 * i, length: 2 }))));
    const { text } = await good('timeline', {});
    for (const n of names) assert.ok(text.includes(n), `${n} is not in\n${text}`);
    const folder = path.join(dir, 'ছবি ও গান');
    fs.mkdirSync(folder, { recursive: true });
    const film = path.join(folder, 'ট্রেলার 50%.kdenlive');
    fs.rmSync(film, { force: true });
    await good('kdenlive', { do: 'save', path: film });
    assert.ok(fs.existsSync(film));
    await good('edit', edit('title', { do: 'title', text: 'চিত্ত বিনিময়\nChitto Binimoy', at: 70, track: 'V1', length: 3 }), /চিত্ত/);
    assert.ok((await good('look', { at: 71 })).image);
  });
  await check('pictures: turned by the phone, very large, see-through', async () => {
    const large = make('48 megapixels.jpg', ['-f', 'lavfi', '-i', 'testsrc2=s=8000x6000:d=1:r=1', '-frames:v', '1', '-q:v', '5']);
    const clear = make('logo.png', ['-f', 'lavfi', '-i', 'color=red@0.5:s=400x200,format=rgba', '-frames:v', '1']);
    const web = make('from the web.webp', ['-f', 'lavfi', '-i', 'testsrc2=s=1200x800:d=1:r=1', '-frames:v', '1']);
    await good('edit', edit('pictures', { do: 'place', file: large, track: 'V1', at: 80, length: 4 }, { do: 'place', file: web, track: 'V1', at: 84, length: 3 }, { do: 'place', file: clear, track: 'V2', at: 81, length: 4 }), /48 megapixels\.jpg 1:20–1:24/, /webp 1:24–1:27/, /logo\.png 1:21–1:25/);
    assert.ok((await good('look', { at: [82, 85] })).image);
  });
  await check('a recording of an hour: its pauses go in one edit', async () => {
    const bit = make('speech bit.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=30', '-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*180*t)*gt(mod(t,10),2)':d=30:s=48000", ...h264]);
    const hour = make('an hour.mp4', ['-stream_loop', '119', '-i', bit, '-c', 'copy']);
    await good('edit', edit('hour', { do: 'place', file: hour, track: 'V1', at: 100 }), /an hour\.mp4 1:40–1:01:4/);
    const t = Date.now();
    await good('edit', edit('pauses', { do: 'remove', pauses: true, from: 100, to: 3700, of: 'A1' }));
    console.log(`     ${Date.now() - t} ms for its pauses`);
    await good('kdenlive', { do: 'undo', count: 2 });
  });
  await check('a film of hundreds of clips', async () => {
    const t = Date.now();
    for (let i = 0; i < 4; i++) await good('edit', edit('many', ...Array.from({ length: 100 }, (_, n) => ({ do: 'place', file: two, track: 'V1', at: 200 + i * 100 + n, in: n % 10, length: 1 }))));
    console.log(`     ${Date.now() - t} ms for 400 clips`);
    const r = Date.now();
    const { text } = await good('timeline', { from: 300, to: 310 });
    console.log(`     ${Date.now() - r} ms to read, ${(await good('timeline', {})).text.length} characters for all of it`);
    assert.ok(text.includes('b-roll.mp4'));
    await good('edit', edit('one more', { do: 'cut', at: 300.5, track: 'V1' }));
  });
}

if (part === 'all' || part === 'window') {
  // Everything else in the window, used by hand as the user would.
  const use = (args, ...wants) => good('window', args, ...wants);
  const lines = (r) => r.text.split('\n').filter((l) => /^\[\d+\]/.test(l)).length;
  const names = (await use({})).text;
  const all = [...names.matchAll(/^(?:Sections open|Behind another one|Closed): (.*)$/gm)].flatMap((m) => m[1].split(', '));
  await check('every section comes to the front', async () => {
    assert.ok(all.length > 15, names);
    const closed = names.match(/^Closed: (.*)$/m)?.[1].split(', ') ?? [];
    const said = [];
    for (const section of all) {
      const r = await use({ section, list: true, close: closed.includes(section) });
      said.push(`${section} ${lines(r)}`);
    }
    console.log(`     things to use in each: ${said.join(', ')}`);
  });
  const id = (await good('timeline', { bin: false })).text.match(/#(\d+) interview one/)[1];
  await check('mixer: level, mute and solo', async () => {
    await use({ section: 'Audio Mixer', do: [{ set: 'A2: dB', to: -9 }, { click: 'A1: Mute track' }] }, /now -9/);
    await good('timeline', {}, /A1[^:\n]*\(muted\)/);
    const button = (await use({ section: 'Audio Mixer' })).text.match(/^\[(\d+)\] button "A1: (?:Mute|Unmute)/m)[1];
    await use({ do: [{ click: button }] });
    assert.ok(!(await state()).includes('(muted)'));
  });
  await check('effects: find one, apply it, change its settings', async () => {
    await use({ do: [{ click: `#${id}` }] });
    await use({ section: 'Effects', do: [{ set: 'Search…', to: 'sepia' }, { wait: 0.4 }, { double: 'Sepia' }] });
    await good('timeline', {}, /interview one[^\n]*\[Sepia\]/);
    await use({ section: 'Effect/Composition Stack', do: [{ set: 'Chrominance U', to: 90 }] }, /now 90/);
    await use({ do: [{ click: 'Delete effect' }] });
    assert.ok(!(await state()).includes('Sepia'));
  });
  await check('the menu of a clip, and dragging clips and media', async () => {
    await use({ do: [{ right: `#${id}` }] }, /A menu is open/, /Change Speed/);
    await use({ do: [{ key: 'Escape' }] });
    const roll = (await good('timeline', { bin: false })).text.match(/#(\d+) b-roll/)[1];
    await use({ do: [{ drag: `#${roll}`, by: [120, 0] }] });
    assert.ok(!/b-roll\.mp4 0:05–0:09/.test(await state()), 'the clip did not move');
  });
  await check('bin: folder, rename, properties', async () => {
    await use({ section: 'Project Bin', do: [{ click: 'Create Folder' }, { wait: 0.3 }, { type: 'Sound', enter: true }] });
    await use({ section: 'Project Bin', list: true }, /row "Sound/);
    await use({ section: 'Project Bin', do: [{ click: 'b-roll.mp4' }, { wait: 0.5 }] });
    await use({ section: 'Clip Properties' }, /1280x720/);
  });
  await check('notes and subtitles', async () => {
    await use({ section: 'Project Notes', do: [{ set: 'text', to: 'Ask for the logo' }] }, /now Ask for the logo/);
    await use({ section: 'Subtitles', do: [{ click: 'Add subtitle' }, { wait: 0.5 }, { set: 'sub text', to: 'Good morning' }] }, /now Good morning/);
  });
  await check('dialogs: a marker, project settings, all settings pages, render', async () => {
    await good('edit', edit('mark', { do: 'marker', at: 3, text: 'here' }));
    await good('kdenlive', { do: 'goto', at: 3 });
    await use({ do: [{ click: 'Edit Timeline Marker…' }] }, /Comment/);
    await use({ do: [{ set: 'Comment', to: 'Intro ends' }, { click: 'OK' }] });
    await good('timeline', {}, /Intro ends/);
    await use({ do: [{ click: 'Project Settings…' }] }, /Dialog "Project Settings"/);
    await bad('window', { section: 'Effects' }, /has to be answered/);
    await use({ do: [{ click: 'Cancel' }] });
    const s = await use({ do: [{ click: 'Configure Kdenlive…' }] }, /Dialog "Configure/);
    const pages = [...s.text.matchAll(/^\[(\d+)\] row "([^"]+)"/gm)].map((m) => m[2]);
    assert.ok(pages.length > 5, s.text);
    for (const p of pages) assert.ok(lines(await use({ do: [{ click: p }], list: true })) > pages.length);
    await use({ do: [{ click: 'Cancel' }] });
    await use({ do: [{ click: 'Render…' }, { wait: 0.5 }], list: true });
    await use({ section: 'Rendering' }, /Output file/);
    await use({ section: 'Rendering', do: [{ click: 'Close' }] });
  });
  await check('a title written on the canvas of the title editor', async () => {
    await use({ do: [{ click: 'Add Title Clip…' }] }, /font size/);
    await use({ see: true });
    await use({ do: [{ click: [320, 320] }, { wait: 0.3 }, { type: 'Hello' }, { click: 'Create Title' }, { wait: 0.5 }] });
    await good('timeline', {}, /Hello|Text/);
  });
  await check('what is the user\'s stays with the user', async () => {
    await bad('window', { do: [{ click: 'Quit' }] }, /for the user to do/);
    await bad('window', { do: [{ key: 'Ctrl+Q' }] }, /for the user to do/);
    await bad('window', { do: [{ click: 'Claude' }] }, /nothing called/);
    await bad('window', { section: 'Claude' }, /no section/);
  });
}
console.log(`${passed} passed, ${failed.length} failed${failed.length ? ': ' + failed.join('; ') : ''}`);
server.kill();
process.exit(failed.length ? 1 : 0);
