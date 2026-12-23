// What the chat beside Kdenlive asks its own server for: what is on the timeline as a message goes
// out, and to point at the place an edit is about while Claude is still writing it.
import { KdenliveError, OWN, connect, dialogText, instances } from './bridge.mjs';
import * as crew from './crew.mjs';
import { Editor, scene } from './edit.mjs';
import { warm } from './graphic.mjs';
import { frames } from './look.mjs';
import { describeProject, projectInfo, resolveHere } from './project.mjs';
import { complete, letGo, roomFor } from './room.mjs';
import { heard } from './shifts.mjs';
import { fmt, stretch } from './time.mjs';
import { written } from './written.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withKdenlive(f) {
  const c = await connect();
  try {
    return await f(c);
  } finally {
    c.close();
  }
}

let told = '';
const now = (saw) =>
  withKdenlive(async (c) => {
    if (!c.info.enabled) return { text: 'The user has switched Claude off in Kdenlive (the Claude button in its toolbar), so nothing can be read or changed there until they switch it on.' };
    if (c.info.dialog) return { text: dialogText(c.info.dialog) };
    const { here, project } = await describeProject(c, { room: 9000 });
    saw(c);
    heard(''); // the message tells Claude how things are now
    const same = project === told;
    told = project;
    return { text: `${here}\n${same ? 'Nothing on the timeline has changed since the message before.' : project}` };
  });

const frame = () =>
  withKdenlive(async (c) => {
    const { playhead } = await c.request('here');
    const { fps } = await projectInfo(c);
    return { image: (await frames(c, [`${playhead}f`], 1280)).data, name: `Picture at ${fmt(playhead, fps)}` };
  });

const helper = ({ who, what }) =>
  withKdenlive(async (c) => {
    const at = stretch(what, (await projectInfo(c)).fps);
    if (at) crew.planned(who, what, at);
  });

// A call that is being written. The pointer goes along with it, and a clip that is going to be
// made shows as an outline, so there is something to see from the first words on.
class Draft {
  constructor(call, tool) {
    this.me = crew.as('', call);
    this.call = call;
    this.tool = tool.split('__').pop();
    this.text = '';
    this.shown = 0;
    this.ghosts = [];
    this.work = Promise.resolve();
    if (this.tool === 'graphic') warm();
  }

  more(text) {
    this.text += text;
    // A graphic's page is long, and what matters here comes before it.
    if (this.tool === 'edit') for (const o of (written(this.text).ops || []).slice(this.shown)) this.then((c) => this.op(c, o, this.shown++));
    if (this.tool === 'graphic' && !this.shown) {
      const a = written(this.text.slice(0, 4000));
      if (a.at !== undefined && (a.style || (a.duration !== undefined && (a.name || a.html)))) {
        this.shown = 1;
        const name = a.name || a.style || 'a graphic';
        this.then(async (c) => {
          const at = await roomFor(c, complete(await resolveHere(c, a), (await projectInfo(c)).fps), this.call);
          this.me.point(at, `designing ${name}`);
          this.me.ghost(this.call, { name, at, progress: 0 });
        });
      }
    }
  }

  then(f) {
    this.work = this.work.then(async () => f((this.c ??= await connect()))).catch(() => {});
  }

  async op(c, o, n) {
    if (o === null || typeof o !== 'object') return;
    if (!this.ed) {
      this.ed = await Editor.on(c);
      await this.ed.read();
    }
    const { at, say } = scene(this.ed, await resolveHere(c, o));
    this.me.point(at, say, { pace: 260 });
    if ((o.do === 'title' || o.do === 'place') && at?.to > at?.from) {
      const key = `${this.call}-${n}`;
      this.ghosts.push(key);
      this.me.ghost(key, { name: String(o.text || o.file?.split(/[\\/]/).pop() || o.clip || ''), at });
    }
  }

  end() {
    this.work.then(() => this.c?.close());
    // The call itself takes over from here. If it never comes, nothing may be left on the timeline.
    this.wait = setTimeout(() => this.drop(), 60000).unref();
  }

  drop() {
    clearTimeout(this.wait);
    drafts.delete(this.call);
    this.work.then(() => {
      this.me.unghost(...this.ghosts, this.call);
      letGo(this.call);
    });
  }
}
const drafts = new Map();

/** A call that was seen coming is now done: its outlines go. */
export async function landed(call) {
  const d = drafts.get(call);
  if (!d) return;
  await d.work;
  clearTimeout(d.wait);
  drafts.delete(call);
  d.me.unghost(...d.ghosts);
}

const QUESTIONS = { now, frame };

export function serve(saw) {
  if (!OWN) return;
  crew.onNews(async (m) => {
    if (m.want) {
      const answer = await (QUESTIONS[m.want]?.(saw) ?? Promise.reject(new KdenliveError('refused', 'unknown'))).catch((e) => ({ error: e.message }));
      crew.answer(m.id, answer);
    } else if (m.do === 'helper') {
      helper(m).catch(() => {});
    } else if (m.do === 'draft') {
      if (m.tool) drafts.set(m.call, new Draft(m.call, m.tool));
      if (m.more) drafts.get(m.call)?.more(m.more);
      if (m.end) drafts.get(m.call)?.end();
      if (m.dropped) drafts.get(m.call)?.drop();
    }
  });
  (async () => {
    for (let n = 0; n < 60 && !crew.watched(); n++) {
      const inst = instances().find((i) => i.pid === OWN);
      if (inst) await crew.join(inst);
      if (!crew.watched()) await sleep(200);
    }
  })();
}
