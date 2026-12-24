// Talks to the bridge plugin inside a running Kdenlive, over a pipe only this user can open.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const HOME = path.join(os.homedir(), '.kdenlive-claude');
const INSTANCES = path.join(HOME, 'instances');
const PROTOCOL = 2;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class KdenliveError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function instances() {
  let files = [];
  try {
    files = fs.readdirSync(INSTANCES).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return files
    .map((f) => {
      const file = path.join(INSTANCES, f);
      try {
        return { ...JSON.parse(fs.readFileSync(file, 'utf8')), file, since: fs.statSync(file).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.since - a.since);
}

function dial(inst) {
  return new Promise((resolve, reject) => {
    const s = net.connect(inst.pipe);
    const t = setTimeout(() => {
      s.destroy();
      reject(new Error('timeout'));
    }, 2500);
    s.once('connect', () => {
      clearTimeout(t);
      resolve(s);
    });
    s.once('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
  });
}

export class Connection {
  #sock;
  #buf = '';
  #next = 0;
  #waiting = new Map();

  constructor(sock, inst) {
    this.#sock = sock;
    this.inst = inst;
    sock.setEncoding('utf8');
    sock.on('data', (d) => this.#read(d));
    sock.on('error', () => {});
    sock.on('close', () => {
      this.closed = true;
      for (const w of this.#waiting.values()) w.reject(new KdenliveError('gone', 'Kdenlive closed (or crashed) during the request.'));
      this.#waiting.clear();
    });
  }

  // The newest Kdenlive that answers; files left behind by one that is gone are cleaned up.
  static async open(inst) {
    try {
      return new Connection(await dial(inst), inst);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') fs.rmSync(inst.file, { force: true });
      return null;
    }
  }

  #read(d) {
    this.#buf += d;
    let n;
    while ((n = this.#buf.indexOf('\n')) >= 0) {
      const line = this.#buf.slice(0, n);
      this.#buf = this.#buf.slice(n + 1);
      const r = JSON.parse(line);
      const w = this.#waiting.get(r.id);
      if (!w) continue;
      this.#waiting.delete(r.id);
      if (r.error) w.reject(new KdenliveError(r.error.code, r.error.message));
      else w.resolve(r.result);
    }
  }

  send(method, params = {}, ms = 15000) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new KdenliveError('gone', 'Kdenlive is no longer running.'));
      const id = ++this.#next;
      const t = setTimeout(async () => {
        this.#waiting.delete(id);
        reject(await this.#whyStuck(method));
      }, ms);
      const done = (f) => (x) => {
        clearTimeout(t);
        f(x);
      };
      this.#waiting.set(id, { resolve: done(resolve), reject: done(reject) });
      this.#sock.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }

  async #whyStuck(method) {
    if (method !== 'ping') {
      const p = await this.send('ping', {}, 1500).catch(() => null);
      if (p?.dialog) return new KdenliveError('dialog_open', dialogText(p.dialog));
    }
    return new KdenliveError('timeout', 'Kdenlive did not answer in time. It may be busy loading or rendering; try again in a moment.');
  }

  // What opens a dialog in Kdenlive only answers once that is closed. Do not wait for it: say what it asks.
  async #orDialog(answer) {
    let over = false;
    const dialog = (async () => {
      for (;;) {
        await sleep(800);
        if (over) return null;
        const p = await this.send('ping', {}, 60000).catch(() => null);
        if (!p) return answer;
        if (p.dialog && !over) throw new KdenliveError('dialog_open', dialogText(p.dialog));
      }
    })();
    try {
      return await Promise.race([answer, dialog]);
    } finally {
      over = true;
      answer.catch(() => {});
    }
  }

  // Wait out short interruptions: the user dragging, another agent's edit, start-up, and clips that
  // Kdenlive is still reading in, which can take longer.
  async request(method, params = {}, ms = 15000, patience = 6000) {
    const began = Date.now();
    for (;;) {
      try {
        return await this.#orDialog(this.send(method, params, ms));
      } catch (e) {
        const most = { user_busy: patience, busy: patience, not_ready: patience, loading: Math.max(patience, 30000) }[e.code] ?? 0;
        if (Date.now() - began >= most) throw e;
        await sleep(e.code === 'loading' ? 50 : 150);
      }
    }
  }

  call(object, name, ...args) {
    return this.request('call', { object, name, args });
  }

  get(object, name) {
    return this.request('get', { object, name });
  }

  close() {
    this.#sock.end();
  }
}

export function dialogText(d) {
  const fields = (d.fields || []).map((f) => `${f.name}=${JSON.stringify(f.value)}${f.label ? ` (${f.label})` : ''}${f.options ? ` of ${JSON.stringify(f.options)}` : ''}`);
  return (
    `Kdenlive is showing a dialog: "${d.title.trim()}" ${(d.text || []).join(' / ')}`.trim() +
    (d.rows?.length ? ` [list: ${d.rows.join('; ')}]` : '') +
    ` [buttons: ${(d.buttons || []).join(', ')}]` +
    (fields.length ? ` [fields: ${fields.join('; ')}]` : '') +
    '. Ask the user, or answer it with kdenlive {do:"dialog"}.'
  );
}

/** What Kdenlive shows before a project is open, for Claude. */
export function startText({ start: at }) {
  if (!at.waiting) return 'Kdenlive is still starting. Try again in a few seconds.';
  if (!at.welcome) return `Kdenlive is waiting at a notice: ${at.crashed ? 'it was not closed properly last time' : 'it was updated'}. kdenlive {do:"open"} goes on from there.`;
  return `Kdenlive shows its welcome screen${at.crashed ? ' (with a line that it was not closed properly last time, which can be ignored)' : ''}. No project is open yet. Ask the user which one they want: they can click it there, or you open it with kdenlive {do:"open", path} or start one with kdenlive {do:"new", format}.${at.recent.length ? ` Listed there: ${at.recent.slice(0, 8).join(' | ')}` : ''}`;
}

// With several Kdenlive windows open, stay with the one used so far while it is there and switched on.
// The chat beside a Kdenlive belongs to that window and never reaches for another.
export const OWN = Number(process.env.KDENLIVE_PANEL) || 0;
let current = OWN || null;
export async function connect() {
  const found = [];
  for (const inst of instances().filter((i) => !OWN || i.pid === OWN).sort((a, b) => (b.pid === current) - (a.pid === current))) {
    const c = await Connection.open(inst);
    if (!c) continue;
    found.push(c);
    c.info = await c.send('ping', {}, 25000); // a large project can take this long to open
    if (c.info.enabled && !c.info.start) break;
  }
  const c = found.find((x) => x.info.enabled && !x.info.start) || found.find((x) => x.info.enabled) || found[0];
  for (const x of found) if (x !== c) x.close();
  if (!c) throw new KdenliveError('not_connected', 'Kdenlive is not open with Claude switched on. Use kdenlive {do:"open"} to start it.');
  if (c.info.protocol !== PROTOCOL) {
    c.close();
    throw new KdenliveError('old_bridge', 'The Claude extension was updated while Kdenlive was open. Ask the user to save the project and close Kdenlive; then kdenlive {do:"open"} opens it again.');
  }
  current = c.info.pid;
  return c;
}
