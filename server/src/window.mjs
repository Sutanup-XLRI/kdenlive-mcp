// Everything in Kdenlive's window that has no quicker way: found by the words on it and used by
// hand, with the pointer of whoever does it. The part inside Kdenlive is bridge/hands.h.
import { KdenliveError } from './bridge.mjs';
import { watched } from './crew.mjs';

export const WINDOW = {
  name: 'window',
  title: "Use any part of Kdenlive's window",
  description: `Your pointer can use everything in Kdenlive that the other tools do not cover: audio mixer, effect settings, subtitles, notes, library, scopes, monitors, toolbars, menus, settings, render and every other dialog. The user's mouse stays free.
{} lists the sections. {section} brings one to the front and lists what is in it, each with a [number]. {find} looks for a word in controls, lists and menu commands.
do – steps in order: {click: "OK"|12|"Project > Render…"}  {double}  {right}  {set: "Volume", to: value|"entry"|"on"|"off"}  {type: "text", into: field, [enter:true]}  {key: "Ctrl+S"|"Return"}  {drag: what, to: what | by: [px, px]}  {scroll: what, by: 3}  {wait: seconds}
What to use: its name, its [number], "#5" for a clip on the timeline, or [x, y] in pixels of the last picture. A dialog or menu that opens is listed by itself. see:true adds a picture of what is in front.
Ask the user before anything that cannot be undone: overwriting or deleting files, closing the project, resetting settings.`,
  inputSchema: {
    type: 'object',
    properties: {
      section: { type: 'string' },
      find: { type: 'string' },
      do: { type: 'array', items: { type: 'object' } },
      list: { type: 'boolean', description: 'list the section or dialog again after the steps' },
      see: { type: 'boolean' },
      close: { type: 'boolean', description: 'close the section at the end' },
      agent: { type: 'string' },
    },
  },
  annotations: { readOnlyHint: false, destructiveHint: true },
};

const refuse = (m) => {
  throw new KdenliveError('refused', m);
};

const line = (c) => {
  if (c.kind === 'words') return `  ${c.name.replace(/\s*\n\s*/g, ' / ')}`;
  const about = c.about ? (c.kind === 'list' ? `  {${c.about}}` : `  (${c.about})`) : '';
  return `[${c.n}] ${c.kind} "${c.name}"${c.value ? `: ${c.value.replace(/\s*\n\s*/g, ' / ')}` : ''}${about}${c.off ? '  (greyed out)' : ''}`;
};

/** What came back from Kdenlive, in as few words as possible. */
export function tell(r, a) {
  const out = [];
  if (r.did?.length) out.push(`Done: ${r.did.join('; ')}.`);
  if (r.front) {
    const what = r.front.menu ? 'A menu is open:' : `${r.front.section ? 'Section' : 'Dialog'}${r.front.title ? ` "${r.front.title}"` : ''}${r.opened ? ' (it was closed; close it again when it is not needed any more: close:true)' : ''}`;
    out.push(what, ...(r.front.controls.length ? r.front.controls.map(line) : ['  (nothing in it now; some sections fill when a clip is selected)']));
  }
  if (r.controls) {
    out.push(...r.controls.map(line));
    if (r.sections?.length) out.push(`Sections: ${r.sections.join(', ')}`);
    if (r.commands?.length) out.push('Menu commands:', ...r.commands.map((x) => `  ${x}`));
    if (!r.controls.length && !r.sections?.length && !r.commands?.length) out.push(`Nothing here is called "${a.find}".`);
  }
  if (r.all) {
    const named = (is) => r.all.filter((x) => x.is === is).map((x) => x.name).join(', ');
    out.push(`Sections open: ${named('open')}`);
    if (named('behind')) out.push(`Behind another one: ${named('behind')}`);
    if (named('closed')) out.push(`Closed: ${named('closed')}`);
    if (r.windows?.length) out.push(`Other windows: ${r.windows.join(', ')}`);
    out.push(`Menus: ${r.menus.join(', ')}`);
  }
  if (r.picture && !out.length) out.push('What is in front now. Places in it are [x, y] in its pixels.');
  return out.join('\n') || 'Done.';
}

/** Steps that a model may write a little differently from how they are described. */
export function steps(list) {
  return list.map((s, i) => {
    if (typeof s === 'string') return { click: s };
    if (!s || typeof s !== 'object') refuse(`Step ${i + 1} is not a step.`);
    const o = { ...s };
    for (const verb of ['click', 'double', 'right', 'drag', 'scroll', 'set', 'into']) if (Array.isArray(o[verb]) && o[verb].length === 1) o[verb] = o[verb][0];
    if (o.set && typeof o.set === 'object' && !Array.isArray(o.set)) {
      const [[name, value]] = Object.entries(o.set);
      Object.assign(o, { set: name, to: value });
    }
    if (o.value !== undefined && o.to === undefined) o.to = o.value;
    if (o.set !== undefined && o.to === undefined) refuse(`Step ${i + 1}: say what to set "${o.set}" to.`);
    return o;
  });
}

export async function useWindow(a, me) {
  if (!watched()) refuse("The part of the extension that uses Kdenlive's window is not loaded in this Kdenlive. Open Kdenlive again with kdenlive {do:\"open\"}.");
  const waits = (a.do || []).reduce((n, s) => n + (Number(s?.wait) || 0), 0);
  const r = await me.use({ section: a.section, find: a.find, list: a.list, see: a.see, close: a.close, ...(a.do?.length ? { steps: steps(a.do) } : {}) }, 30000 + (a.do?.length || 0) * 1500 + waits * 1000);
  if (!r) refuse('Kdenlive did not answer. It may be busy, or a dialog may be in the way: look at the window.');
  if (r.error) refuse([r.error, r.did?.length ? `Before that: ${r.did.join('; ')}.` : '', r.front ? tell({ front: r.front }, a) : ''].filter(Boolean).join('\n'));
  me.did = r.did?.at(-1)?.replace(/ \(now .*\)$/, '') || '';
  const text = { type: 'text', text: tell(r, a) };
  return r.picture ? [text, { type: 'image', data: r.picture, mimeType: 'image/jpeg' }] : [text];
}
