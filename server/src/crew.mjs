// Tells the panel inside Kdenlive who is working where, so the user can watch it happen: a pointer
// for every agent, and clips that show while they are still being made. It is only for show. If the
// panel is missing or does not answer, every edit goes on exactly the same.
import net from 'node:net';

const HELLO = JSON.stringify({ do: 'hello', panel: !!process.env.KDENLIVE_PANEL }) + '\n';
let sock = null;
let alive = false;
let tried = { pipe: '', at: 0 };
let hear = () => {};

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
          else hear(m);
        } catch {
          /* only for show */
        }
        done();
      }
    });
    s.on('error', () => {});
    s.on('close', () => {
      if (s === sock) alive = false;
      done();
    });
    setTimeout(done, 400).unref();
    s.unref();
  });
}

export const watched = () => alive;
export const onDraft = (f) => (hear = f);
const tell = (o) => alive && sock.write(JSON.stringify(o) + '\n');

/** What one agent shows of itself during one call. */
export function as(who, call) {
  const me = { who: who || '', ...(call ? { call } : {}) };
  return {
    who,
    // Fly to a place: {clips} or {track, from, to} in frames, or {part: "monitor"|"bin"}.
    point: (at, say, more) => tell({ do: 'point', ...me, at, say, ...more }),
    // Something was done there just now.
    click: (at, say) => tell({ do: 'click', ...me, at, say }),
    say: (say, progress) => tell({ do: 'say', ...me, say, progress }),
    // A clip that is still being made.
    ghost: (key, news) => tell({ do: 'ghost', ...me, key, ...news }),
    unghost: (key) => tell({ do: 'unghost', key }),
    // This call is over. `did` is what the name tag then says.
    did: '',
    idle(ok) {
      tell({ do: 'idle', ...me, ok, say: ok ? this.did && `✓ ${this.did}` : '✕ that did not work' });
    },
  };
}
export const plan = (parts) => tell({ do: 'plan', parts });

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
