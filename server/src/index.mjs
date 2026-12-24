#!/usr/bin/env node
// MCP server: gives Claude hands inside the Kdenlive window the user is working in.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { KdenliveError, OWN, connect, dialogText, startText } from './bridge.mjs';
import { findEffects } from './catalog.mjs';
import * as crew from './crew.mjs';
import { edit } from './edit.mjs';
import { describeFormat, parseFormat } from './format.mjs';
import { finish, graphic } from './graphic.mjs';
import { claim, undo } from './history.mjs';
import { open, prepare, sweepScratch } from './launch.mjs';
import { listen } from './listen.mjs';
import { background, frames, render, renderStatus } from './look.mjs';
import { beside } from './beside.mjs';
import * as panel from './panel.mjs';
import { backupOnce, describeBin, describeProject, projectInfo, projectName, readProject, resolveHere, usualFormat } from './project.mjs';
import { INSTRUCTIONS } from './prompts.mjs';
import { complete, letGo, roomFor } from './room.mjs';
import { currentTime, forget, heard, news, stand } from './shifts.mjs';
import { STYLE_LIST, STYLE_NAMES } from './styles.mjs';
import { fmt, toFrames } from './time.mjs';
import { WINDOW, useWindow } from './window.mjs';

const VERSION = '1.2.0';

const time = { type: ['number', 'string'] };
const OPS = `Ops, in order. Times: seconds (12.5), "m:ss.cc", "h:mm:ss" or frames ("120f"). "playhead" = where the user is now. clip = id (8), "V1@12.5" (track@time), "last" (just placed) or "selected" (what the user has selected); [8, 9] for several. [x] = optional.
place {clip: bin id/name | file: full path, track, at: time|"end", [in, out | length], [only:"video"|"audio"], [room:"push"|"replace"]}
title {text, at, [length=4, track=next free one above the footage, position:"center"|"lower-third"|"top"|"bottom"|"upper-third"|%, size, font: "Montserrat Medium", color, align, box:color, outline, shadow:false, typewriter:frames per letter]}
cut {at: time|[times], [track|clip]}  – default: all unlocked tracks
trim {clip, [start], [end], [ripple]}  – new timeline start/end
move {clip, [at|by], [track]}   slip {clip, by}   delete {clip, [ripple]}
remove {from, to | ranges:[[from, to],…] | pauses: seconds, e.g. 0.5, [of: track with the voice], [leave=0.2], [from, to]; [keep: track|[tracks] that run on uncut, such as music], [close=true]}  – cuts sections, or every pause that long, out of all tracks and closes up; all times as they are before
gap {at, length, [track]}   speed {clip, percent, [keep_pitch]}   enable {clip, on}  – a clip on an audio track: just its sound
fade {clip, [in], [out]}   crossfade {clip, [length=1, 0 removes it], [side:"start"|"end"]}
animate {clip, [in, out: left|right|top|bottom|fade|zoom|pop|spin, joined with "+"], [duration=0.5, out_duration], [ease], [zoom:{from=1,to=1.15,x,y (focus %), start, duration, ease}], [keys:[{t, x, y (px offset), scale, rotate, opacity 0-1, ease}]]}  – in, out and zoom each leave the others as they are
transform {clip, [scale, x, y (centre %), rotate, opacity]}  – resting size and place, e.g. picture-in-picture
effect {clip|track, id, [set:{param: value | [[t, value, ease]]}], [remove], [on]}  – find ids and params with kdenlive find
match {clip|track, like: a clip that looks right, best of the same scene, [strength=0-1]}  – measures the pictures and evens out brightness, contrast and cast with lift_gamma_gain; then look
volume {clip, db: number|[[t, db]]}   duck {clip|track: the music, under: track with the voice, [db=-12], [fade=0.4]}  – music goes down wherever somebody talks
marker {at, text, [category 0-9], [delete]}   track {track, [name, lock, off]}   add_track {kind:"video"|"audio", [name, above|below: track]}
place and title also take animate:{…}. ease, the same names everywhere: smooth (usual)|linear|fast|soft|spring|bounce, or exactly in|out|fast-in|fast-out|spring-in|bounce-in|hold.`;

const TOOLS = [
  {
    name: 'timeline',
    title: 'Read the timeline',
    description: 'What is in the project open in Kdenlive right now: the user\'s playhead, selected clips and in/out zone, tracks, clips (#id name start–end, source start, fades, effects), markers and the bin.',
    inputSchema: { type: 'object', properties: { from: time, to: time, bin: { type: 'boolean', description: 'include the project bin (default true)' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'edit',
    title: 'Edit the timeline',
    description: `Change the timeline live. All ops happen as one undo step, or none.\n${OPS}`,
    inputSchema: {
      type: 'object',
      properties: {
        ops: { type: 'array', minItems: 1, items: { type: 'object', properties: { do: { type: 'string' } }, required: ['do'] } },
        label: { type: 'string', description: 'few words for the undo history and the on-screen tag' },
        agent: { type: 'string', description: 'name to show when several agents work in parallel' },
      },
      required: ['ops'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'look',
    title: 'See the picture',
    description: 'See the finished picture at one or more timeline times or at "playhead" (up to 9, as one contact sheet), or the Kdenlive window itself. Does not move the user\'s playhead.',
    inputSchema: { type: 'object', properties: { at: { type: 'array', items: time, maxItems: 9 }, width: { type: 'integer', description: 'pixels per picture (default 768, or 480 for several)' }, window: { type: 'boolean' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'listen',
    title: 'Listen to the sound',
    description: 'Measure the sound on the timeline: how loud each clip is, where the pauses are, and with beats:true the pace and beat of music, to cut on. It hears loudness, not words.',
    inputSchema: { type: 'object', properties: { from: time, to: time, track: { type: 'string', description: 'default: all with sound' }, pause: { type: 'number', description: 'shortest pause in seconds (default 0.5)' }, beats: { type: 'boolean' }, agent: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'graphic',
    title: 'Make a motion graphic',
    description: `Animated text and graphics with a transparent background, placed on an upper track. A ready style is quickest and starts at once:
${STYLE_LIST}
"|" in text starts a new line. Colours, fonts and lengths have good defaults; set them only to fit the film. at = start; for sweep the cut itself.
Only if no style fits, write html (HTML/CSS/SVG/canvas): the body is the full video frame in px. Animate with CSS, WAAPI or SMIL (stepped exactly), or define window.seek = (seconds) => {…}. No network, no timers.`,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'two or three words' }, at: time, duration: time, track: { type: 'string', description: 'default: the next free one above the footage' },
        style: { type: 'string', enum: STYLE_NAMES }, text: { type: 'string' }, sub: { type: 'string' }, items: { type: 'array', items: { type: 'string' } },
        color: { type: 'string' }, accent: { type: 'string' }, background: { type: 'string' }, font: { type: 'string' }, position: { type: 'string', description: 'such as "bottom left"' }, x: { type: 'number' }, y: { type: 'number' },
        agent: { type: 'string' }, html: { type: 'string' },
      },
      required: ['at'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'kdenlive',
    title: 'Kdenlive project and window',
    description: `status – connection, project, undo history
open {[path]} – start Kdenlive, or open a project in it
new {format: "1920x1080 60" | "vertical 1080x1920 30" | "4k 25" …, [path: file to save it as]} – a new project. Take the format from the footage or ask the user
save {[path]}   goto {at}
undo {[steps=1], [any]} – takes back Claude's latest calls, one per step; any:true also takes back the user's own
redo {[steps]}
find {text} – search effects; an exact id shows its settings
import {files:[…]} – add media to the bin
render {[from, to, path, height]} – draft MP4 of a section   render_status – renders and graphics still being made
dialog {[button], [set:{field:value}]} – read or answer a dialog Kdenlive is showing; ask the user first unless it is harmless`,
    inputSchema: {
      type: 'object',
      properties: {
        do: { type: 'string', enum: ['status', 'open', 'new', 'save', 'goto', 'undo', 'redo', 'find', 'import', 'render', 'render_status', 'dialog'] },
        path: { type: 'string' }, format: { type: 'string' }, files: { type: 'array', items: { type: 'string' } }, text: { type: 'string' }, at: time, from: time, to: time,
        height: { type: 'integer' }, steps: { type: 'integer' }, any: { type: 'boolean' }, button: { type: 'string' }, set: { type: 'object' },
      },
      required: ['do'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  WINDOW,
  {
    name: 'advanced',
    title: 'Use any Kdenlive command',
    description:
      'For what the other tools do not cover. describe {object} lists the calls of: core, timeline, model, guides, projectmanager, mainwindow, bin, projectmonitor, subtitles. call {object, name, args} runs one. actions {text} searches Kdenlive\'s menu commands; action {name} runs one. Read the timeline afterwards to check.',
    inputSchema: {
      type: 'object',
      properties: { do: { type: 'string', enum: ['describe', 'call', 'actions', 'action'] }, object: { type: 'string' }, name: { type: 'string' }, args: { type: 'array' }, text: { type: 'string' } },
      required: ['do'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
];

const refuse = (m) => {
  throw new KdenliveError('refused', m);
};

// The project and sequence Claude last read. Clip numbers and times mean nothing in another one.
let seen = null;
const place = (c) => `${c.info.pid} ${c.info.timeline} ${projectName(c)}`;

async function withKdenlive(f, { changes = false } = {}) {
  const c = await connect();
  try {
    // Building its window, or reading a project: that ends by itself.
    for (const from = Date.now(); !c.info.ready && !c.info.dialog && !c.info.start?.waiting && Date.now() - from < 30000; ) {
      await new Promise((r) => setTimeout(r, 250));
      c.info = await c.send('ping', {}, 25000);
    }
    await crew.join(c.inst);
    if (!c.info.enabled) refuse('The user has switched Claude off in Kdenlive (the Claude button in the toolbar). Ask them to switch it on.');
    if (c.info.start && !c.info.dialog) refuse(startText(c.info)); // a question comes first
    if (seen !== place(c)) forget(); // nothing known about another timeline helps here
    if (changes && seen && seen !== place(c)) refuse(`Another project or sequence is in front now: ${projectName(c)}. Nothing was changed. Read it with timeline, and check with the user if this is not what they meant.`);
    seen ??= place(c);
    return await f(c);
  } finally {
    c.close();
  }
}

// A time in a helper's call, as it is now. Claude itself is only told what moved: it may know already.
const mine = (t, a, me, fps) => (a.agent && t !== undefined ? currentTime(t, me.base, a.agent, fps) : t);

// Tell about the safety copy once, with the first answer that succeeds.
let copied = '';
async function safely(c) {
  const file = await backupOnce(c);
  if (file) copied = `\n(Safety copy of the project from before Claude's first edit: ${file})`;
}
const andCopy = (text) => {
  const t = text + copied;
  copied = '';
  return t;
};

async function timelineTool(a, me) {
  return withKdenlive(async (c) => {
    await crew.calm();
    seen = place(c);
    const { fps } = await projectInfo(c);
    const r = await describeProject(c, { from: toFrames(mine(a.from, a, me, fps) ?? 0, fps), to: a.to === undefined ? Infinity : toFrames(mine(a.to, a, me, fps), fps), bin: a.bin !== false });
    me.point(r.picked.length ? { clips: r.picked } : { from: r.playhead, to: r.playhead }, 'reading the timeline');
    return `${r.here}\n${r.project}`;
  });
}

async function editTool(a, me) {
  return withKdenlive(async (c) => {
    await safely(c);
    const ops = Array.isArray(a.ops) ? a.ops.map((o) => (o?.clips !== undefined && o.clip === undefined ? { ...o, clip: o.clips } : o)) : a.ops;
    const lines = await edit(c, await resolveHere(c, { ...a, ops }), me);
    me.did = a.label || `${lines.length} change${lines.length > 1 ? 's' : ''}`;
    return andCopy(lines.join('\n'));
  }, { changes: true });
}

// 75 is 1:15 for people. Times that are written another way stay as they are.
const onTheClock = (t) => (Number.isFinite(Number(t)) ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : t);

async function lookTool(a, me) {
  if (a.at !== undefined && !Array.isArray(a.at)) a = { ...a, at: [a.at] };
  return withKdenlive(async (c) => {
    me.point({ part: 'monitor' }, a.at?.length ? `looking at ${a.at.slice(0, 3).map(onTheClock).join(', ')}${a.at.length > 3 ? '…' : ''}` : 'looking at the window');
    await crew.calm();
    if ((a.window || !a.at?.length) && crew.watched()) return useWindow({ see: true, list: false }, me);
    if (a.window || !a.at?.length) {
      const r = await c.request('screenshot', { what: 'window', max_width: a.width ?? 1400 }, 20000);
      return [{ type: 'image', data: r.png ?? r.data, mimeType: 'image/png' }];
    }
    const { fps } = await projectInfo(c);
    const { at } = await resolveHere(c, { at: a.at.map((t) => mine(t, a, me, fps)) });
    const r = await frames(c, at, a.width);
    return [{ type: 'text', text: r.text }, { type: 'image', data: r.data, mimeType: r.mimeType }];
  });
}

async function listenTool(a, me) {
  return withKdenlive(async (c) => {
    await crew.calm();
    const { fps } = await projectInfo(c);
    const { from, to } = await resolveHere(c, { from: mine(a.from, a, me, fps), to: mine(a.to, a, me, fps) });
    return listen(c, { ...a, from, to }, (at) => me.point(at, a.beats ? 'listening for the beat' : 'listening'));
  });
}

// Drawing can take longer than a chat waits for one answer, so it goes on by itself if it must.
async function graphicTool(a, me) {
  const name = a.name || (a.text ? String(a.text).replace(/\s*[|\n]\s*/g, ' ').slice(0, 40) : a.style) || 'graphic';
  const key = me.call || crypto.randomUUID();
  const job = background(`the graphic "${name}"`, async () => {
    try {
      const drawn = await withKdenlive(async (c) => {
        const { fps } = await projectInfo(c);
        a = complete({ ...(await resolveHere(c, { ...a, at: mine(a.at, a, me, fps) })), name }, fps);
        await safely(c);
        const at = await roomFor(c, a, key, () => edit(c, { label: `track for ${name}`, agent: a.agent, ops: [{ do: 'add_track', kind: 'video' }] }, me));
        me.point(at, `drawing ${name}`);
        me.ghost(key, { name, at, progress: 0 });
        at.moved = (to) => me.ghost(key, { at: to }); // others may shorten the film meanwhile
        const film = await graphic(c, a, (progress, image) => {
          me.ghost(key, { progress, image });
          me.say(`drawing ${name}`, progress);
        });
        return { ...film, at };
      }, { changes: true });
      const { at } = drawn;
      try {
        const lines = await withKdenlive((c) => edit(c, { label: name, agent: a.agent, quick: true, ops: [{ do: 'place', file: drawn.file, track: `id:${at.track}`, at: `=${at.from}f`, length: `${drawn.frames}f` }] }, me), { changes: true });
        me.did = name;
        return `${lines.join('\n')}\nSaved as ${drawn.file}, with its .html source beside it.`;
      } catch (e) {
        e.message += ` The graphic itself is ready: ${drawn.file}. Place it with edit {do:"place", file:…} somewhere free, or on another track.`;
        throw e;
      }
    } finally {
      letGo(key);
      me.unghost(key);
    }
  });
  return andCopy(await job);
}

async function openTool(a) {
  if (a.do === 'new' && !a.format) {
    const usual = usualFormat();
    refuse(`Which format? Ask the user, or take it from their footage.${usual ? ` Their usual one in Kdenlive is ${usual}; do not take it without asking.` : ''} Then: kdenlive {do:"new", format:"1920x1080 60", path}.`);
  }
  const fresh = a.do === 'new' ? { ...parseFormat(a.format), file: a.path } : undefined;
  const { c, notes } = await open({ project: fresh ? undefined : a.path, fresh, said: '' });
  try {
    seen = null;
    const { info } = c;
    if (info.ready) await crew.present(c.inst);
    if (info.start && !info.dialog) return [startText(info), ...notes].join('\n');
    if (info.dialog) return [`Kdenlive ${info.kdenlive} is open.`, dialogText(info.dialog), ...notes].join('\n');
    const { W, H, fps, bin } = await readProject(c);
    const form = describeFormat({ w: W, h: H, num: fps });
    const empty = !bin.some((b) => b.kind !== 'sequence');
    return [
      `Kdenlive ${info.kdenlive} is open with ${fresh ? 'a new project' : empty ? 'an empty project' : 'the project'} ${projectName(c)}: ${form}. Claude is ${info.enabled ? 'on' : 'off (the user can switch it on with the Claude button)'}.`,
      empty && !fresh ? 'If the film needs another format, start one with kdenlive {do:"new", format} before the first clip goes in.' : '',
      ...notes,
    ].filter(Boolean).join('\n');
  } finally {
    c.close();
  }
}

async function kdenliveTool(a, me) {
  if (a.do === 'open' || a.do === 'new') return openTool(a);
  if (a.do === 'render_status') return renderStatus();
  if (a.do === 'status') {
    const c = await connect();
    try {
      if (c.info.start) return c.info.dialog ? dialogText(c.info.dialog) : startText(c.info);
      const u = c.info.ready ? await c.request('undo_state').catch(() => null) : null;
      return [
        `Kdenlive ${c.info.kdenlive}, ${c.info.window}${c.info.modified ? ', unsaved changes' : ''}. Claude is ${c.info.enabled ? 'on' : 'off (the user can switch it on with the Claude button)'}.`,
        c.info.dialog ? dialogText(c.info.dialog) : '',
        u ? `Latest steps: ${u.recent.length ? u.recent.slice(0, 15).join(' < ') : 'none'}` : '',
      ].filter(Boolean).join('\n');
    } finally {
      c.close();
    }
  }
  return withKdenlive(async (c) => {
    const doing = { save: 'saving the project', undo: 'undoing', redo: 'redoing', find: `looking up “${a.text}”`, import: 'adding files', render: 'rendering a test' }[a.do];
    if (doing) me.point(a.do === 'import' ? { part: 'bin' } : a.do === 'render' ? { part: 'monitor' } : undefined, doing);
    if (a.do === 'undo' || a.do === 'redo') await crew.calm();
    switch (a.do) {
      case 'save': {
        if (a.path) {
          const file = path.resolve(/\.kdenlive$/i.test(a.path) ? a.path : `${a.path}.kdenlive`);
          if (fs.existsSync(file)) refuse(`${file} already exists. Choose another name, or let the user save over it in Kdenlive.`);
          if (!(await c.request('call', { object: 'projectmanager', name: 'saveFileAs', args: [file, false, false] }, 60000))) refuse(`Kdenlive could not save to ${file}.`);
          c.info = await c.send('ping', {}, 25000);
          seen = place(c);
          return `Saved as ${file}.`;
        }
        if (projectName(c) === 'Untitled') refuse('This project has never been saved. Ask the user where to save it and give path.');
        if (!(await c.request('call', { object: 'projectmanager', name: 'saveFile', args: [] }, 60000))) refuse('Kdenlive could not save the project.');
        return `Saved ${projectName(c)}.`;
      }
      case 'goto': {
        const { fps } = await projectInfo(c);
        const f = toFrames((await resolveHere(c, { at: a.at })).at, fps);
        await c.call('timeline', 'setPosition', f);
        return `The playhead is at ${fmt(f, fps)}.`;
      }
      case 'undo':
      case 'redo':
        return undo(c, a, a.do === 'redo');
      case 'find':
        return findEffects(c.inst.exe, a.text, new Set((await c.request('actions')).map((x) => x.name.replace(/^effect_/, ''))));
      case 'import': {
        if (!a.files?.length) refuse('import needs files.');
        const { Editor } = await import('./edit.mjs');
        const ed = await Editor.on(c);
        const got = await ed.bring(a.files);
        return 'In the bin:\n' + describeBin(Object.values(got), ed.fps);
      }
      case 'render':
        return render(c, { ...(await resolveHere(c, { from: a.from, to: a.to })), file: a.path, height: a.height });
      case 'dialog': {
        const was = await c.send('dialog');
        if (!was) return 'No dialog is open in Kdenlive now. If there was one, it has been answered already.';
        for (const [name, value] of Object.entries(a.set || {})) await c.send('dialog_set', { name, value });
        if (!a.button) return dialogText(await c.send('dialog'));
        await c.send('dialog_click', { button: a.button });
        // Kdenlive carries out what was chosen, which can take a moment or bring up the next question.
        let d = was;
        for (let i = 0; d && d.title === was.title && String(d.text) === String(was.text) && i < 20; i++) {
          await new Promise((r) => setTimeout(r, 100));
          d = await c.send('dialog', {}, 30000);
        }
        return `Clicked "${a.button}" in "${was.title}". ${d ? dialogText(d) : 'The dialog is closed.'}`;
      }
      default:
        return refuse(`Unknown: ${a.do}`);
    }
  }, { changes: ['save', 'undo', 'redo', 'import'].includes(a.do) });
}

async function windowTool(a, me) {
  return withKdenlive(async (c) => {
    await crew.calm();
    if (!a.do?.length) return useWindow(a, me);
    if (!c.info.dialog) await safely(c);
    return claim(c, Symbol(), () => useWindow(a, me));
  });
}

async function advancedTool(a) {
  return withKdenlive(async (c) => {
    if (a.do === 'describe') return JSON.stringify(await c.request('describe', { object: a.object }));
    if (a.do === 'actions') {
      const w = String(a.text || '').toLowerCase().split(/\s+/);
      const hits = (await c.request('actions')).filter((x) => w.every((y) => `${x.name} ${x.text}`.toLowerCase().includes(y)));
      const ours = w.some((x) => ['new', 'open', 'save', 'undo', 'redo', 'import'].includes(x)) ? '\nA new project, open, save, undo, redo and import: kdenlive {do:"new"|"open"|"save"|"undo"|"redo"|"import"}.' : '';
      return (hits.slice(0, 60).map((x) => `${x.name} – ${x.text}${x.enabled ? '' : ' (not available now)'}`).join('\n') || 'No such command.') + ours;
    }
    await safely(c);
    const r = await claim(c, Symbol(), () => (a.do === 'action' ? c.request('action', { name: a.name }) : c.request('call', { object: a.object, name: a.name, args: a.args || [] })));
    return r === null || r === undefined ? 'Done.' : JSON.stringify(r);
  }, { changes: ['call', 'action'].includes(a.do) });
}

const HANDLERS = { timeline: timelineTool, edit: editTool, look: lookTool, listen: listenTool, graphic: graphicTool, kdenlive: kdenliveTool, window: windowTool, advanced: advancedTool };

const server = new Server({ name: 'kdenlive', version: VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  let me;
  try {
    const f = HANDLERS[params.name] || refuse(`Unknown tool ${params.name}.`);
    const a = params.arguments || {};
    const words = Object.keys(TOOLS.find((t) => t.name === params.name).inputSchema.properties);
    const odd = Object.keys(a).filter((k) => k !== 'agent' && !words.includes(k)); // helpers give their name with every call
    if (odd.length) refuse(`${params.name} does not know ${odd.map((k) => `"${k}"`).join(', ')}. It takes ${words.join(', ')}.`);
    me = crew.as(a.agent, params._meta?.['claudecode/toolUseId']);
    me.base = stand(a.agent);
    const r = await f(a, me);
    me.idle(true);
    const more = [news(me.base, a.agent), await beside(params.name === 'kdenlive' && a.do === 'open')].filter(Boolean).join('\n');
    const content = typeof r === 'string' ? [{ type: 'text', text: r }] : r;
    return { content: more ? [...content, { type: 'text', text: more }] : content };
  } catch (e) {
    me?.idle(false);
    if (process.env.KDENLIVE_MCP_DEBUG) console.error(e);
    return { isError: true, content: [{ type: 'text', text: [e.message || String(e), me ? news(me.base, me.who) : ''].filter(Boolean).join('\n') }] };
  } finally {
    if (me) heard(me.who, me.base);
    panel.landed(me?.call);
  }
});
sweepScratch();
prepare().catch(() => {});
panel.serve((c) => (seen = place(c)));
await server.connect(new StdioServerTransport());
process.stdin.once('end', finish);
