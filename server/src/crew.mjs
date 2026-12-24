// Tells the panel inside Kdenlive who is working where, so the user can watch it happen: a pointer
// for every agent, and clips that show while they are still being made. It is only for show. If the
// panel is missing or does not answer, every edit goes on exactly the same.
import net from 'node:net';

const HELLO = JSON.stringify({ do: 'hello', panel: !!process.env.KDENLIVE_PANEL }) + '\n';
let sock = null;
let alive = false;
let tried = { pipe: '', at: 0 };
let hear = () => {};
const waiting = new Map();
let asked = 0;

/** Join the Kdenlive that is being worked in. Takes a moment the first time, nothing after that. */
export function join(inst) {
  const pipe = inst.pipe.replace('kdenlive-claude-', 'kdenlive-claude-panel-');
  if (tried.pipe === pipe && (alive || Date.now() - tried.at < 3000)) return;
  sock?.destroy();
  alive = false;
  tried = { pipe, at: Date.now() };
  return new Promise((done) => {
    const s = (sock = net.connect(pipe));
    let buf = '';
    s.setEncoding('utf8');
    s.on('connect', () => s.write(HELLO));
    s.on('data', (d) => {
      buf += d;
      for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
        try {
          const m = JSON.parse(buf.slice(0, n));
          if (m.panel && s === sock) alive = true;
          else if (m.reply) waiting.get(m.reply)?.(m);
          else hear(m);
        } catch {
          /* only for show */
        }
        done();
      }
    });
    s.on('error', () => {});
    s.on('close', () => {
      if (s === sock) {
        alive = false;
        for (const f of waiting.values()) f(null);
      }
      done();
    });
    setTimeout(done, 400).unref();
    s.unref();
  });
}

/** The panel that shows it, by the name of its pipe, or nothing. */
export const watched = () => alive && tried.pipe;
/** Is the chat in that Kdenlive? One that was started before the extension was updated has none. */
export async function present(inst) {
  for (let i = 0; i < 12; i++) {
    if (i) await new Promise((r) => setTimeout(r, 250)); // it may still be opening
    await join(inst);
    if (alive) return true;
    tried.at = 0;
  }
  return false;
}
/** What the panel of the chat beside Kdenlive says: a question, or what Claude is writing. */
export const onNews = (f) => (hear = f);
const tell = (o) => alive && sock.write(JSON.stringify(o) + '\n');
export const answer = (id, o) => tell({ do: 'answer', id, ...o });

/** Something only the part inside Kdenlive can do. Answers null if it is not there or takes too long. */
export function ask(o, ms) {
  return new Promise((done) => {
    if (!alive) return done(null);
    const id = ++asked;
    const end = (m) => {
      clearTimeout(t);
      waiting.delete(id);
      done(m);
    };
    const t = setTimeout(() => end(null), ms);
    waiting.set(id, end);
    tell({ ...o, id });
  });
}

/** What one agent shows of itself during one call. */
export function as(who, call) {
  const me = { who: who || '', ...(call ? { call } : {}) };
  return {
    who,
    call,
    // Fly to a place: {clips} or {track, from, to} in frames, or {part: "monitor"|"bin"}.
    point: (at, say, more) => tell({ do: 'point', ...me, at, say, ...more }),
    // Something was done there just now.
    click: (at, say) => tell({ do: 'click', ...me, at, say }),
    say: (say, progress) => tell({ do: 'say', ...me, say, progress }),
    // Use Kdenlive's window by hand, see window.mjs.
    use: (o, ms) => ask({ do: 'hands', ...me, ...o }, ms),
    // A clip that is still being made.
    ghost: (key, news) => tell({ do: 'ghost', ...me, key, ...news }),
    unghost(...keys) {
      for (const key of keys) tell({ do: 'unghost', key });
    },
    // This call is over. `did` is what the name tag then says.
    did: '',
    idle(ok) {
      tell({ do: 'idle', ...me, ok, say: ok ? this.did && `✓ ${this.did}` : '✕ that did not work' });
    },
  };
}
// A stretch of the timeline that somebody is going to work on.
export const planned = (who, what, at) => tell({ do: 'plan', who, what, at });

// Kdenlive is held still during an edit, so parallel edits take turns here and not in Kdenlive.
let line = Promise.resolve();
let queue = 0;
export async function inTurn(f) {
  const before = line;
  let done;
  line = new Promise((r) => (done = r));
  queue++;
  await before;
  queue--;
  try {
    return await f();
  } finally {
    done();
  }
}
export const othersWait = () => queue > 0;
export const calm = () => line;
