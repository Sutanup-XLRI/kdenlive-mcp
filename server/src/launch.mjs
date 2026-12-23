// Finding Kdenlive, starting it with the bridge, and running the tools it ships with.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, KdenliveError, OWN, connect, instances } from './bridge.mjs';
import { callingChat } from './chat.mjs';
import { panelArgs } from './prompts.mjs';
import { fetchNode, findNode, own as ownNode } from './runtime.mjs';

const WIN = process.platform === 'win32';
const EXE = WIN ? '.exe' : '';
const here = path.dirname(fileURLToPath(import.meta.url));
const exists = (p) => !!p && fs.existsSync(p);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function run(file, args, { timeout = 60000, input } = {}) {
  return new Promise((resolve, reject) => {
    const p = execFile(file, args, { timeout, windowsHide: true, maxBuffer: 64 << 20 }, (e, stdout, stderr) => {
      if (e) reject(Object.assign(new Error(`${path.basename(file)} failed: ${(String(stderr) || e.message).trim().slice(-400)}`), { code: e.code, stdout, stderr }));
      else resolve({ stdout, stderr });
    });
    if (input !== undefined) p.stdin.end(input);
  });
}

// true, false, or null when the system does not say.
async function isRunning() {
  try {
    if (WIN) {
      const { stdout } = await run('tasklist.exe', ['/FI', 'IMAGENAME eq kdenlive.exe', '/NH', '/FO', 'CSV'], { timeout: 8000 });
      return /kdenlive\.exe/i.test(stdout);
    }
    await run('pgrep', ['-x', 'kdenlive'], { timeout: 4000 });
    return true;
  } catch (e) {
    return !WIN && e.code === 1 ? false : null;
  }
}

async function registryExe() {
  for (const key of ['HKCU\\Software\\Classes', 'HKLM\\Software\\Classes']) {
    for (const k of ['Applications\\kdenlive.exe', 'Kdenlive.Document', 'kdenlive']) {
      try {
        const { stdout } = await run('reg.exe', ['query', `${key}\\${k}\\shell\\open\\command`, '/ve'], { timeout: 4000 });
        const m = stdout.match(/"([^"]+kdenlive\.exe)"/i) || stdout.match(/REG_SZ\s+(\S.*?kdenlive\.exe)/i);
        if (exists(m?.[1])) return m[1];
      } catch {
        /* not registered there */
      }
    }
  }
  return null;
}

export async function findKdenlive() {
  const set = process.env.KDENLIVE_PATH;
  if (set && !set.startsWith('${')) {
    const p = [set, path.join(set, `kdenlive${EXE}`), path.join(set, 'bin', `kdenlive${EXE}`)].find((x) => exists(x) && fs.statSync(x).isFile());
    if (p) return p;
    throw new KdenliveError('no_kdenlive', `There is no Kdenlive at the path set in the extension's settings: ${set}`);
  }
  const known = readJson(path.join(HOME, 'kdenlive.json'))?.exe;
  if (exists(known)) return known;
  if (WIN) {
    const roots = [process.env.ProgramFiles, process.env.ProgramW6432, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')];
    const hit = roots.filter(Boolean).map((r) => path.join(r, 'kdenlive', 'bin', 'kdenlive.exe')).find(exists);
    if (hit) return hit;
    const reg = await registryExe();
    if (reg) return reg;
  } else {
    const hit = (process.env.PATH || '').split(':').map((d) => path.join(d, 'kdenlive')).find(exists);
    if (hit) return hit;
  }
  throw new KdenliveError('no_kdenlive', 'Kdenlive was not found. Set the path to kdenlive.exe in the extension\'s settings (Claude Desktop > Settings > Extensions > Kdenlive).');
}

function readJson(f) {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

// Written beside its place and then moved there, so that nobody reads half of it.
function put(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.part`;
  fs.writeFileSync(part, data);
  try {
    fs.renameSync(part, file);
  } catch (e) {
    fs.rmSync(part, { force: true }); // in use right now
    if (!exists(file)) throw e;
  }
}

const hash = (...data) => data.reduce((h, d) => h.update(d), crypto.createHash('sha256')).digest('hex').slice(0, 12);

// What runs inside Kdenlive: the bridge that does the work, and the chat with the pointers.
export const PLUGINS = 'claudebridge,claudepanel';

// Kdenlive must be able to read them outside Claude's own (possibly sandboxed) folder, and a
// running Kdenlive keeps its copies locked, so every build gets a folder of its own.
export function installPlugins() {
  const names = PLUGINS.split(',').map((n) => n + (WIN ? '.dll' : '.so'));
  const rel = path.join('plugins', WIN ? 'win32' : 'linux', 'generic');
  const src = [path.join(here, rel), path.join(here, '..', rel)].find(exists);
  if (!src || !exists(path.join(src, names[0]))) throw new KdenliveError('broken_install', 'The add-on for Kdenlive is missing from the extension. Reinstall it.');
  const files = names.filter((n) => exists(path.join(src, n))).map((n) => [n, fs.readFileSync(path.join(src, n))]);
  const dir = path.join(HOME, 'bridge', hash(...files.map(([, d]) => d)));
  for (const [n, data] of files) {
    const dst = path.join(dir, 'generic', n);
    if (!exists(dst) || fs.statSync(dst).size !== data.length) put(dst, data);
  }
  return dir;
}

// ---- the chat beside Kdenlive

// Claude Desktop's own list of tools, where the user may have more than connectors. Its place is
// given as other programs see it: the Store version of Claude Desktop keeps it somewhere else.
function desktopConfig() {
  const e = process.env;
  const roots = [];
  if (WIN) {
    const packages = e.LOCALAPPDATA && path.join(e.LOCALAPPDATA, 'Packages');
    for (const p of exists(packages) ? fs.readdirSync(packages) : []) if (/^Claude_/.test(p)) roots.push(path.join(packages, p, 'LocalCache', 'Roaming', 'Claude'));
    if (e.APPDATA) roots.push(path.join(e.APPDATA, 'Claude'));
  } else {
    roots.push(path.join(e.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Claude'));
  }
  return roots.map((r) => path.join(r, 'claude_desktop_config.json')).filter(exists).slice(0, 1);
}

// The panel starts these same tools for its own chat, from a copy that stays when Claude Desktop
// updates or moves the extension.
function serverCopy() {
  const data = fs.readFileSync(fileURLToPath(import.meta.url));
  const file = path.join(HOME, 'server', hash(data), 'index.mjs');
  if (!exists(file) || fs.statSync(file).size !== data.length) put(file, data);
  return file;
}

const panelFile = path.join(HOME, 'panel.json');

/** Everything the panel needs to start Claude. `chat` is the one that opens Kdenlive now. */
async function setPanel(chat) {
  if (OWN) return;
  const node = await findNode();
  const { opened, session, brief, folder } = readJson(panelFile) || {};
  const env = process.env.KDENLIVE_PATH && !process.env.KDENLIVE_PATH.startsWith('${') ? { KDENLIVE_PATH: process.env.KDENLIVE_PATH } : {};
  const ran = process.env.CLAUDE_CODE_EXECPATH;
  put(
    panelFile,
    JSON.stringify(
      {
        ...(exists(ran) && /claude(\.exe)?$/i.test(ran) ? { claude: ran } : {}),
        // Without a Node.js on this computer one is fetched, and the panel looks for it at `node`.
        server: { type: 'stdio', command: node || '', args: [serverCopy()], env, alwaysLoad: true },
        ...(node ? {} : { node: ownNode, ...(noNode ? { failed: noNode } : {}) }),
        configs: desktopConfig(),
        args: panelArgs(),
        ...(chat ? { opened: Math.floor(Date.now() / 1000), ...chat } : { opened, session, brief, folder }),
      },
      null,
      1,
    ),
  );
  if (!node && !noNode) {
    fetching ??= fetchNode().then(
      () => setPanel(),
      (e) => {
        noNode = e.message || String(e);
        return setPanel();
      },
    );
  }
}
let fetching = null;
let noNode = '';

/** After an update of the extension: the shortcut on the desktop then starts the new version too. */
export async function prepare() {
  const exe = readJson(path.join(HOME, 'kdenlive.json'))?.exe;
  if (OWN || !exists(exe)) return;
  if (WIN) writeLauncher(exe, installPlugins());
  await setPanel();
}

function writeLauncher(exe, plugins) {
  const cmd = path.join(HOME, 'Kdenlive with Claude.cmd');
  const text = ['@echo off', 'chcp 65001 >nul', `set "QT_PLUGIN_PATH=${plugins}"`, `set "QT_QPA_GENERIC_PLUGINS=${PLUGINS}"`, 'echo started> "%~dp0started.txt"', `cd /d "${path.dirname(exe)}"`, `start "" "${exe}" %*`, ''].join('\r\n');
  put(cmd, text);
  return cmd;
}

async function makeShortcut(cmd, exe) {
  const q = (s) => `'${s.replace(/'/g, "''")}'`;
  const ps = [
    "$f = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Kdenlive + Claude.lnk'",
    '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($f)',
    `$s.TargetPath = ${q(cmd)}`,
    `$s.WorkingDirectory = ${q(path.dirname(exe))}`,
    `$s.IconLocation = ${q(exe + ',0')}`,
    '$s.WindowStyle = 7',
    "$s.Description = 'Kdenlive with the Claude button'",
    '$s.Save()',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'Write-Output $f',
  ].join('; ');
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], { timeout: 20000 });
  const file = stdout.trim();
  if (!exists(file)) throw new Error('no shortcut');
  return file;
}

function cleanEnv(extra) {
  const env = { ...process.env, ...extra };
  for (const k of Object.keys(env)) if (/^(ELECTRON_|NODE_|CHROME_|CLAUDE(?!_CONFIG_DIR$))/i.test(k)) delete env[k];
  return env;
}

export async function open(project, said) {
  if (project && !exists(project)) throw new KdenliveError('no_file', `There is no project at ${project}.`);
  const asked = Date.now();
  const chat = () => {
    const found = OWN ? null : callingChat(asked);
    return { ...found, brief: said || '' }; // Claude's own words, for a chat that is not kept here
  };
  let c = await connect().catch((e) => {
    if (e.code === 'not_connected') return null;
    throw e;
  });
  const notes = [];
  if (!c) {
    if (await isRunning()) {
      throw new KdenliveError('without_bridge', 'Kdenlive is already open, but it was started the ordinary way, without the Claude button. Ask the user to save and close it, then call this again. (Opening it from the "Kdenlive + Claude" desktop shortcut avoids this.)');
    }
    const exe = await findKdenlive();
    const plugins = installPlugins();
    fs.mkdirSync(HOME, { recursive: true });
    await setPanel(chat());
    fs.writeFileSync(path.join(HOME, 'kdenlive.json'), JSON.stringify({ exe }));
    const started = path.join(HOME, 'started.txt'); // written by the launcher
    const env = { QT_PLUGIN_PATH: plugins, QT_QPA_GENERIC_PLUGINS: PLUGINS };
    const direct = () => spawn(exe, [], { detached: true, stdio: 'ignore', cwd: path.dirname(exe), env: cleanEnv(env) }).unref();
    if (WIN) {
      fs.rmSync(started, { force: true });
      const cmd = writeLauncher(exe, plugins);
      const mark = path.join(HOME, 'shortcut.txt');
      if (!exists(mark)) {
        try {
          fs.writeFileSync(mark, await makeShortcut(cmd, exe));
          notes.push('Put a "Kdenlive + Claude" shortcut on the desktop.');
        } catch {
          notes.push(`Could not create a desktop shortcut; "${cmd}" starts Kdenlive with Claude.`);
        }
      }
      // Through Explorer, so Kdenlive runs as the user's own program and not inside Claude's app sandbox.
      spawn('explorer.exe', [cmd], { detached: true, stdio: 'ignore' }).unref();
    } else {
      direct();
    }
    const from = Date.now();
    let retried = false;
    while (!c && Date.now() - from < 55000) {
      await sleep(500);
      c = instances().length ? await connect().catch(() => null) : null;
      // Only if Explorer never ran the launcher: a slow computer must not end up with two Kdenlives.
      if (!c && WIN && !retried && Date.now() - from > 12000 && !exists(started) && (await isRunning()) === false) {
        retried = true;
        direct();
      }
    }
    if (!c) throw new KdenliveError('slow_start', 'Kdenlive was started but has not finished opening. It may be waiting for the user: at its welcome screen, or, if it was not closed properly last time, at the question "Kdenlive crashed on last start", where "Start Normally" is right. Tell the user, then try again.');
  }
  try {
    // By now the chat that asked has been written down, if it was not before.
    if (!OWN) await setPanel(chat());
    for (let i = 0; i < 40 && !c.info.ready && !c.info.dialog; i++) {
      await sleep(500);
      c.info = await c.send('ping', {}, 25000);
    }
    if (project) {
      if (c.info.modified) throw new KdenliveError('unsaved', 'The project that is open now has unsaved changes. Ask the user whether to save it first (kdenlive {do:"save"}).');
      await c.request('call', { object: 'projectmanager', name: 'openFile', args: [project] }, 60000);
      c.info = await c.send('ping', {}, 25000);
    }
    if (fetching) {
      await Promise.race([fetching, sleep(30000)]);
      if (noNode) notes.push(`The chat beside Kdenlive needs Node.js, and it could not be downloaded (${noNode}). Ask the user to install it from https://nodejs.org; after that the chat works without another step. Until then you can work in Kdenlive from here.`);
    }
    return { info: c.info, inst: c.inst, notes };
  } finally {
    c.close();
  }
}

// melt, ffmpeg and ffprobe live next to kdenlive.exe; on Linux they are usually on the PATH.
export function tool(inst, name) {
  const dir = path.dirname(inst.exe);
  const names = name === 'melt' && !WIN ? ['melt', 'melt-7'] : [name];
  const dirs = [dir, ...(WIN ? [] : (process.env.PATH || '').split(':'))];
  for (const d of dirs) for (const n of names) if (exists(path.join(d, n + EXE))) return path.join(d, n + EXE);
  throw new KdenliveError('no_tool', `${name} was not found next to Kdenlive.`);
}

export function scratch(name) {
  const dir = path.join(HOME, 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, name);
}

export function sweepScratch() {
  const dir = path.join(HOME, 'tmp');
  for (const f of exists(dir) ? fs.readdirSync(dir) : []) {
    const p = path.join(dir, f);
    try {
      if (Date.now() - fs.statSync(p).mtimeMs > 24 * 3600e3) fs.rmSync(p, { recursive: true, force: true });
    } catch {
      /* in use */
    }
  }
}

export const videosFolder = () => path.join(os.homedir(), 'Videos');
