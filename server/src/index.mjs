#!/usr/bin/env node
// MCP server: gives Claude hands inside the Kdenlive window the user is working in.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { KdenliveError, connect, dialogText } from './bridge.mjs';
import { findEffects } from './catalog.mjs';
import * as crew from './crew.mjs';
import { edit } from './edit.mjs';
import { graphic } from './graphic.mjs';
import { open, sweepScratch } from './launch.mjs';
import { background, frames, render, renderStatus } from './look.mjs';
import { backupOnce, describeBin, describeTimeline, projectInfo, projectName, readProject, readTimeline, resolveHere, selected } from './project.mjs';
import { fmt, toFrames } from './time.mjs';

const VERSION = '1.0.0';

const INSTRUCTIONS = `You are editing inside the Kdenlive window the user has open, live, next to them. Changes appear at once; every edit call is one step in their undo history.
- Start with timeline. Clip ids change after cuts and undo, so read again before relying on old ones; the user may have edited in between.
- Do what was asked, exactly. Ask before extras. Never touch a locked track.
- Put related changes in one edit call: they happen together or not at all.
- Motion: use Kdenlive's own keyframes (edit: animate, transform, effect) and titles first. They cost little and the user can adjust them. Use graphic only for what Kdenlive cannot draw: animated text by letter or word, charts, maps, shapes, logos.
- Check picture changes with look (a few well-chosen times in one call), not by assuming.
- Render short sections only. The user renders the finished film.
- Several edit calls may run in parallel; give each a short agent name (e.g. "Transitions") so the user sees who changed what.`;

const time = { type: ['number', 'string'] };
const OPS = `Ops, in order. Times: seconds (12.5), "m:ss.cc", "h:mm:ss" or frames ("120f"). "playhead" = where the user is now. clip = id (8), "V1@12.5" (track@time), "last" (just placed) or "selected" (what the user has selected). [x] = optional.
place {clip: bin id/name | file: full path, track, at: time|"end", [in, out | length], [only:"video"|"audio"], [room:"push"|"replace"]}
title {text, at, [length=4, track="V2", position:"center"|"lower-third"|"top"|"bottom"|"upper-third"|%, size, font, color, align, box:color, outline, shadow:false, typewriter:frames per letter]}
cut {at: time|[times], [track|clip]}  – default: all unlocked tracks
trim {clip, [start], [end], [ripple]}  – new timeline start/end
move {clip, [at|by], [track]}   slip {clip, by}   delete {clip|[clips], [ripple]}
remove {from, to, [close=true]}  – cuts a section out of all tracks and closes up
gap {at, length, [track]}   speed {clip, percent, [keep_pitch]}   enable {clip, on}  – a clip on an audio track: just its sound
fade {clip, [in], [out]}   crossfade {clip, [length=1, 0 removes it], [side:"start"|"end"]}
animate {clip, [in, out: left|right|top|bottom|fade|zoom|pop|spin, joined with "+"], [duration=0.5, out_duration], [ease: smooth|linear|fast|spring|bounce|soft], [zoom:{from=1,to=1.15,x,y (focus %), start, duration, ease}], [keys:[{t, x, y (px offset), scale, rotate, opacity 0-1, ease}]]}
transform {clip, [scale, x, y (centre %), rotate, opacity]}  – resting size and place, e.g. picture-in-picture
effect {clip|track, id, [set:{param: value | [[t, value, ease]]}], [remove], [on]}  – find ids and params with kdenlive find
volume {clip, db: number|[[t, db]]}
marker {at, text, [category 0-9], [delete]}   track {track, [name, lock, off]}   add_track {kind:"video"|"audio", [name, above|below: track]}
place and title also take animate:{…}. keys/effect ease: linear|hold|soft|in|out|fast-in|fast-out|spring-in|spring|bounce-in|bounce.`;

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
    name: 'graphic',
    title: 'Make a motion graphic',
    description:
      'Draw a motion graphic as HTML/CSS/SVG/canvas, render it with a transparent background, and place it on an upper track. Only for what Kdenlive\'s own titles, effects and keyframes cannot do. The body is the full video frame in px. Animate with CSS animations, WAAPI or SMIL (they are stepped exactly), or define window.seek = (seconds) => {…} for canvas/JS. No network, no timers.',
    inputSchema: {
      type: 'object',
      properties: { html: { type: 'string' }, duration: time, name: { type: 'string' }, at: time, track: { type: 'string', description: 'default V2' }, agent: { type: 'string' } },
      required: ['html', 'duration', 'at'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'kdenlive',
    title: 'Kdenlive project and window',
    description: `status – connection, project, undo history
open {[path]} – start Kdenlive with Claude inside, and open a project
save {[path]}   goto {at}
undo {[steps=1], [any]} – takes back Claude's latest edits; any:true also takes back the user's own
redo {[steps]}
find {text} – search effects; an exact id shows its settings
import {files:[…]} – add media to the bin
render {[from, to, path, height]} – draft MP4 of a section   render_status – renders and graphics still being made
dialog {[button], [set:{field:value}]} – read or answer a dialog Kdenlive is showing; ask the user first unless it is harmless`,
    inputSchema: {
      type: 'object',
      properties: {
        do: { type: 'string', enum: ['status', 'open', 'save', 'goto', 'undo', 'redo', 'find', 'import', 'render', 'render_status', 'dialog'] },
        path: { type: 'string' }, files: { type: 'array', items: { type: 'string' } }, text: { type: 'string' }, at: time, from: time, to: time,
        height: { type: 'integer' }, steps: { type: 'integer' }, any: { type: 'boolean' }, button: { type: 'string' }, set: { type: 'object' },
      },
      required: ['do'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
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
    await crew.join(c.inst);
    if (!c.info.enabled) refuse('The user has switched Claude off in Kdenlive (the Claude button in the toolbar). Ask them to switch it on.');
    if (changes && seen && seen !== place(c)) refuse(`Another project or sequence is in front now: ${projectName(c)}. Nothing was changed. Read it with timeline, and check with the user if this is not what they meant.`);
    seen ??= place(c);
    return await f(c);
  } finally {
    c.close();
  }
}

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

const seconds = (args, fps, name, fallback) => (args[name] === undefined ? fallback : toFrames(args[name], fps));

async function readTimelineTool(a, me) {
  return withKdenlive(async (c) => {
    await crew.calm();
    seen = place(c);
    const wantBin = a.bin !== false;
    const p = wantBin ? await readProject(c) : await projectInfo(c);
    const tl = await readTimeline(c);
    const end = Math.max(0, ...tl.items.map((i) => i.end));
    const out = [`${projectName(c)}${c.info.modified ? ' (unsaved changes)' : ''}: ${p.W}x${p.H}, ${+p.fps.toFixed(3)} fps, length ${fmt(end, p.fps)}`];
    const here = await c.request('here');
    const picked = selected(tl, here);
    me.point(picked.length ? { clips: picked.map((i) => i.id) } : { from: here.playhead ?? 0, to: here.playhead ?? 0 }, 'reading the timeline');
    out.push(`The user's playhead is at ${fmt(here.playhead ?? 0, p.fps)}, selected: ${picked.slice(0, 20).map((i) => `#${i.id} ${i.name}`).join(', ') || 'nothing'}${picked.length > 20 ? ` …${picked.length - 20} more` : ''}, in/out zone ${fmt(here.zone[0], p.fps)}–${fmt(here.zone[1], p.fps)}`);
    out.push(describeTimeline(tl, p.fps, { from: seconds(a, p.fps, 'from', 0), to: seconds(a, p.fps, 'to', Infinity) }));
    const guides = await c.request('model', { object: 'guides', numbered: { text: 257, frame: 259 }, depth: 0 }).catch(() => []);
    const marks = (guides || []).filter((g) => Number.isFinite(g.frame));
    if (marks.length) out.push('Markers: ' + marks.slice(0, 60).map((g) => `${fmt(g.frame, p.fps)} "${g.text}"`).join(', ') + (marks.length > 60 ? ` …${marks.length - 60} more` : ''));
    if (wantBin) {
      const bin = p.bin.filter((b) => b.kind !== 'sequence');
      out.push(`Bin:${bin.length ? '\n' + describeBin(bin.slice(0, 120), p.fps) : ' empty'}${bin.length > 120 ? `\n  …${bin.length - 120} more` : ''}`);
    }
    return out.join('\n');
  });
}

async function editTool(a, me) {
  return withKdenlive(async (c) => {
    await safely(c);
    const lines = await edit(c, await resolveHere(c, a), me);
    me.did = a.label || `${lines.length} change${lines.length > 1 ? 's' : ''}`;
    return andCopy(lines.join('\n'));
  }, { changes: true });
}

async function lookTool(a, me) {
  return withKdenlive(async (c) => {
    me.point({ part: 'monitor' }, a.at?.length ? `looking at ${a.at.slice(0, 3).join(', ')}${a.at.length > 3 ? '…' : ''}` : 'looking at the window');
    await crew.calm();
    if (a.window || !a.at?.length) {
      const r = await c.request('screenshot', { what: 'window', max_width: a.width ?? 1400 }, 20000);
      return [{ type: 'image', data: r.png ?? r.data, mimeType: 'image/png' }];
    }
    const { at } = await resolveHere(c, { at: a.at });
    const r = await frames(c, at, a.width);
    return [{ type: 'text', text: r.text }, { type: 'image', data: r.data, mimeType: r.mimeType }];
  });
}

// Places on the timeline that belong to graphics still being drawn.
const reserved = new Map();

// Finds out where a graphic goes before it is drawn, not after.
async function roomFor(c, a) {
  const { fps } = await projectInfo(c);
  const tl = await readTimeline(c);
  const length = toFrames(a.duration, fps);
  const start = (t) => (a.at === 'end' ? Math.max(0, ...(t?.items ?? tl.items).map((i) => i.end)) : toFrames(a.at ?? 0, fps));
  const taken = (t, from) => t.items.find((i) => i.start < from + length && i.end > from) || [...reserved.values()].find((r) => r.track === t.id && r.from < from + length && r.to > from);
  const spot = (t, from) => ({ track: t.id, from, to: from + length });
  if (a.track !== undefined) {
    const t = tl.tracks.find((x) => x.tag?.toLowerCase() === String(a.track).toLowerCase()) || tl.tracks.find((x) => x.name && x.name.toLowerCase() === String(a.track).toLowerCase());
    if (!t || t.audio) refuse(`There is no video track "${a.track}". Tracks: ${tl.tracks.map((x) => x.tag).join(', ')}.`);
    const from = start(t);
    const there = taken(t, from);
    if (there || t.locked) refuse(t.locked ? `${t.tag} is locked.` : `${t.tag} is not free from ${fmt(from, fps)} to ${fmt(from + length, fps)}: ${there.name} is there. Leave track out to use the next free one, or choose another time.`);
    return spot(t, from);
  }
  // The lowest free track above the footage.
  const video = tl.tracks.filter((t) => !t.audio).reverse();
  const from = start();
  const t = (video.length > 1 ? video.slice(1) : video).find((x) => !x.locked && !taken(x, from));
  return t ? spot(t, from) : refuse(`No upper video track is free from ${fmt(from, fps)} to ${fmt(from + length, fps)}. Add one first: edit {do:"add_track", kind:"video"}.`);
}

// Drawing can take longer than a chat waits for one answer, so it goes on by itself if it must.
async function graphicTool(a, me) {
  const name = a.name || 'graphic';
  const key = crypto.randomUUID();
  const job = background(`the graphic "${name}"`, async () => {
    try {
      const drawn = await withKdenlive(async (c) => {
        a = await resolveHere(c, a);
        const at = await roomFor(c, a);
        reserved.set(key, { ...at, name });
        me.point(at, `drawing ${name}`);
        me.ghost(key, { name, at, progress: 0 });
        await safely(c);
        return graphic(c, a, (progress, image) => {
          me.ghost(key, { progress, image });
          me.say(`drawing ${name}`, progress);
        });
      }, { changes: true });
      const at = reserved.get(key);
      try {
        const lines = await withKdenlive((c) => edit(c, { label: name, agent: a.agent, ops: [{ do: 'place', file: drawn.file, track: `id:${at.track}`, at: `${at.from}f`, length: `${drawn.frames}f` }] }, me), { changes: true });
        me.did = name;
        return `${lines.join('\n')}\nSaved as ${drawn.file}, with its .html source beside it.`;
      } catch (e) {
        e.message += ` The graphic itself is ready: ${drawn.file}. Place it with edit {do:"place", file:…} somewhere free, or on another track.`;
        throw e;
      }
    } finally {
      reserved.delete(key);
      me.unghost(key);
    }
  });
  return andCopy(await job);
}

async function kdenliveTool(a, me) {
  if (a.do === 'open') {
    const { info, notes } = await open(a.path);
    seen = null;
    return [`Kdenlive ${info.kdenlive} is open with Claude ${info.enabled ? 'on' : 'off'}: ${info.window}`, ...notes, info.dialog ? dialogText(info.dialog) : ''].filter(Boolean).join('\n');
  }
  if (a.do === 'render_status') return renderStatus();
  if (a.do === 'status') {
    const c = await connect();
    try {
      const u = c.info.ready ? await c.request('undo_state').catch(() => null) : null;
      return [
        `Kdenlive ${c.info.kdenlive}, ${c.info.window}${c.info.modified ? ', unsaved changes' : ''}. Claude is ${c.info.enabled ? 'on' : 'off (the user can switch it on with the Claude button)'}.`,
        c.info.dialog ? dialogText(c.info.dialog) : '',
        u ? `Latest steps: ${u.recent.length ? u.recent.join(' < ') : 'none'}` : '',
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
      case 'redo': {
        const done = [];
        for (let n = 0; n < Math.max(1, a.steps ?? 1); n++) {
          const u = await c.request('undo_state');
          if (a.do === 'undo') {
            const top = u.recent[0];
            if (!top) break;
            if (!a.any && !/^Claude\b/.test(top)) {
              if (done.length) break;
              refuse(`The latest step is the user's own ("${top}"), so nothing was undone. Ask them; any:true undoes it too.`);
            }
            done.push(top);
          } else if (u.index >= u.count) break;
          else done.push('1 step');
          await c.request(a.do);
        }
        return done.length ? `${a.do === 'undo' ? 'Undid' : 'Redid'}: ${done.join(', ')}` : `There is nothing to ${a.do}.`;
      }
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
        for (const [name, value] of Object.entries(a.set || {})) await c.send('dialog_set', { name, value });
        if (a.button) await c.send('dialog_click', { button: a.button });
        const d = await c.send('dialog');
        return d ? dialogText(d) : 'No dialog is open.';
      }
      default:
        return refuse(`Unknown: ${a.do}`);
    }
  }, { changes: ['save', 'undo', 'redo', 'import'].includes(a.do) });
}

async function advancedTool(a) {
  return withKdenlive(async (c) => {
    if (a.do === 'describe') return JSON.stringify(await c.request('describe', { object: a.object }));
    if (a.do === 'actions') {
      const w = String(a.text || '').toLowerCase().split(/\s+/);
      const hits = (await c.request('actions')).filter((x) => w.every((y) => `${x.name} ${x.text}`.toLowerCase().includes(y)));
      return hits.slice(0, 60).map((x) => `${x.name} – ${x.text}${x.enabled ? '' : ' (not available now)'}`).join('\n') || 'No such command.';
    }
    await safely(c);
    const r = a.do === 'action' ? await c.request('action', { name: a.name }) : await c.request('call', { object: a.object, name: a.name, args: a.args || [] });
    return r === null || r === undefined ? 'Done.' : JSON.stringify(r);
  }, { changes: ['call', 'action'].includes(a.do) });
}

const HANDLERS = { timeline: readTimelineTool, edit: editTool, look: lookTool, graphic: graphicTool, kdenlive: kdenliveTool, advanced: advancedTool };

const server = new Server({ name: 'kdenlive', version: VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  let me;
  try {
    const f = HANDLERS[params.name] || refuse(`Unknown tool ${params.name}.`);
    const a = params.arguments || {};
    me = crew.as(a.agent, params._meta?.['claudecode/toolUseId']);
    const r = await f(a, me);
    me.idle(true);
    return { content: typeof r === 'string' ? [{ type: 'text', text: r }] : r };
  } catch (e) {
    me?.idle(false);
    if (process.env.KDENLIVE_MCP_DEBUG) console.error(e);
    return { isError: true, content: [{ type: 'text', text: e.message || String(e) }] };
  }
});
sweepScratch();
await server.connect(new StdioServerTransport());
