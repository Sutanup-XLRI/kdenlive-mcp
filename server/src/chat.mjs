// The chat Kdenlive is opened from, so that the panel beside Kdenlive can go on from there. Claude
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

function readChat(file) {
  let opens = 0;
  let cwd = '';
  for (const l of tail(file, 1 << 20).split('\n')) {
    if (!l.includes('"tool_use"') || !/kdenlive/i.test(l)) continue;
    const o = parse(l);
    if (!o || o.isSidechain) continue;
    const parts = Array.isArray(o.message?.content) ? o.message.content : [];
    if (!parts.some((p) => p.type === 'tool_use' && /kdenlive/i.test(p.name) && p.input?.do === 'open')) continue;
    opens = Date.parse(o.timestamp) || 0;
    cwd = o.cwd || cwd;
  }
  return { opens, cwd };
}

/** The chat that asked for Kdenlive just now: its id and its folder. */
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
  return best && { session: best.session, folder: fs.existsSync(best.cwd) ? best.cwd : '' };
}
