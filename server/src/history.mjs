// Whose steps are in Kdenlive's undo history. An edit carries Claude's name there. What Claude did by
// hand has Kdenlive's own names, and so has a file on its way to the timeline ("Add clip"), so those
// are kept in mind here. All steps of one call belong together: they are taken back as one.
import { KdenliveError } from './bridge.mjs';
import { projectName } from './project.mjs';

const LONG = 120000; // hundreds of cuts in one step take Kdenlive 20 seconds and more
const known = new Map(); // project and place in its history → { name, group }
const key = (c, i) => `${c.info.pid} ${projectName(c)} ${i}`;

/** Run something, and remember the steps it adds as Claude's. */
export async function claim(c, group, f) {
  const state = () => c.request('undo_state').catch(() => null);
  const before = await state();
  try {
    return await f();
  } finally {
    const after = await state();
    for (let i = before?.index ?? Infinity; i < (after?.index ?? 0); i++) known.set(key(c, i), { name: after.recent[after.index - 1 - i], group });
  }
}

function whose(c, i, name) {
  const step = known.get(key(c, i));
  if (step?.name === name) return step;
  return /^Claude\b/.test(name) ? { group: i } : null;
}

/** Take back, or bring back, what the last calls did. The user's own steps stay, unless `any`. */
export async function undo(c, { steps = 1, any }, again = false) {
  const done = [];
  let group;
  for (let left = Math.max(1, steps); ; ) {
    const u = await c.request('undo_state');
    const name = again ? u.next_redo : u.next_undo;
    if (name === null) break;
    const mine = whose(c, again ? u.index : u.index - 1, name);
    if (!mine || mine.group !== group) {
      if (!left) break;
      if (!mine && !any) {
        if (done.length) break;
        throw new KdenliveError('refused', again ? `The next step is the user's own ("${name}"), so nothing was redone. Ask them; any:true redoes it too.` : `The latest step is the user's own ("${name}"), so nothing was undone. Ask them; any:true undoes it too.`);
      }
      left--;
      group = mine?.group;
      done.push(name);
    } else if (/^Claude\b/.test(name)) done[done.length - 1] = name;
    await c.request(again ? 'redo' : 'undo', {}, LONG);
  }
  return done.length ? `${again ? 'Redid' : 'Undid'}: ${done.join(', ')}` : `There is nothing to ${again ? 'redo' : 'undo'}.`;
}

/** Take back the steps of one group, as long as they are the latest. Answers whether none is left. */
export async function withdraw(c, group) {
  for (;;) {
    const u = await c.request('undo_state');
    if (u.next_undo === null || whose(c, u.index - 1, u.next_undo)?.group !== group) break;
    await c.request('undo', {}, LONG);
    known.delete(key(c, u.index - 1));
  }
  const prefix = key(c, '');
  return ![...known].some(([k, step]) => k.startsWith(prefix) && step.group === group);
}
