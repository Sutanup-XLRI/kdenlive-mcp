// The chat Kdenlive is opened from, so that the one beside Kdenlive can go on from there. Claude
// keeps its chats on this computer; the one that is asking to open Kdenlive right now is the one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const folder = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

// The end of a file, from the start of a line.
function tail(file, bytes) {
  const size = fs.statSync(file).size;
  const from = Math.max(0, size - bytes);
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(size - from);
    fs.readSync(fd, b, 0, b.length, from);
    const t = b.toString('utf8');
    return from ? t.slice(t.indexOf('\n') + 1) : t;
  } finally {
    fs.closeSync(fd);
  }
}

const parse = (l) => {
  try {
    return JSON.parse(l);
  } catch {
    return null;
  }
};

const words = (t) => String(t).replace(/<(system-reminder|kdenlive-now|ide_[a-z_]+|command-[a-z]+|local-command-[a-z]+)[^>]*>[\s\S]*?<\/\1>/g, '').trim();
const short = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

function readChat(file) {
  const said = [];
  let opens = 0;
  let cwd = '';
  let size = 0;
  for (const l of tail(file, 3 << 20).split('\n')) {
    if (!/"type":"(user|assistant)"|queued_command/.test(l) || l.length > 2 << 20) continue;
    const o = parse(l);
    if (!o || o.isSidechain || o.isMeta) continue;
    cwd = o.cwd || cwd;
    const queued = o.attachment?.type === 'queued_command';
    const content = queued ? o.attachment.prompt : o.message?.content;
    const user = queued || o.type === 'user';
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    for (const p of parts) {
      if (p.type === 'text' && words(p.text)) said.push({ user, text: words(p.text) });
      if (p.type === 'tool_use' && /kdenlive/i.test(p.name) && p.input?.do === 'open') opens = Date.parse(o.timestamp) || 0;
    }
    const u = !user && o.message?.usage;
    if (u) size = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  }
  return { said, opens, cwd, size };
}

/** The chat that asked for Kdenlive in the last minutes: its id, its folder, and a brief if it is long. */
export function callingChat(since) {
  const root = folder();
  const files = [];
  for (const d of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const dir = path.join(root, d);
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.jsonl')) continue;
        const file = path.join(dir, f);
        const at = fs.statSync(file).mtimeMs;
        if (at > since - 60e3) files.push({ file, at });
      }
    } catch {
      /* not a folder */
    }
  }
  let best = null;
  for (const { file } of files.sort((a, b) => b.at - a.at).slice(0, 8)) {
    try {
      const chat = readChat(file);
      if (chat.opens > since - 60e3 && (!best || chat.opens > best.opens)) best = { ...chat, session: path.basename(file, '.jsonl') };
    } catch {
      /* being written, or gone */
    }
  }
  if (!best) return null;
  // Carrying a long chat on whole would be slow at every step, and cost the user's plan dearly.
  const brief = best.size > 45000 ? briefOf(best.said) : '';
  return { session: best.session, folder: fs.existsSync(best.cwd) ? best.cwd : '', brief };
}

export function briefOf(said) {
  const out = [];
  let left = 7000;
  for (const s of [...said].reverse()) {
    const line = `${s.user ? 'User' : 'Claude'}: ${short(s.text, s.user ? 900 : 500)}`;
    left -= line.length;
    if (left < 0) break;
    out.unshift(line);
  }
  return out.join('\n');
}
