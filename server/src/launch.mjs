// Finding Kdenlive, starting it with the bridge, and running the tools it ships with.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, KdenliveError, OWN, connect, instances } from './bridge.mjs';
import { callingChat } from './chat.mjs';
import { describeFormat, formatName, inFormat } from './format.mjs';
import { drop, projectInfo, projectName, snapshot } from './project.mjs';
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

// The Kdenlives on this computer: [{pid, age: seconds, window: has it one?}]. null is "the system does not say".
async function running() {
  try {
    if (!WIN) {
      const { stdout } = await run('ps', ['-C', 'kdenlive', '-o', 'pid=,etimes=,stat='], { timeout: 4000 });
      return stdout.trim().split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => !/^Z/.test(p[2])).map((p) => ({ pid: +p[0], age: +p[1], window: null }));
    }
    const script = "Get-Process kdenlive | ForEach-Object { '' + $_.Id + ' ' + [int]((Get-Date) - $_.StartTime).TotalSeconds + ' ' + $_.MainWindowHandle }";
    const more = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 }).then((r) => r.stdout, () => '');
    const list = await run('tasklist.exe', ['/FI', 'IMAGENAME eq kdenlive.exe', '/NH', '/FO', 'CSV'], { timeout: 8000 }).then((r) => r.stdout.replace(/\0/g, ''), () => null);
    const listed = list && [...list.matchAll(/"kdenlive\.exe","(\d+)"/gi)].map((m) => +m[1]);
    if (listed && !listed.length) return [];
    const known = new Map([...(await more).matchAll(/^(\d+) (\d+) (\d+)/gm)].map((m) => [+m[1], { pid: +m[1], age: +m[2], window: m[3] !== '0' }]));
    return listed ? listed.map((pid) => known.get(pid) || { pid, age: null, window: null }) : [...known.values()];
  } catch {
    return []; // ps finds none, or there is no such program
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

const started = path.join(HOME, 'started.txt'); // written whenever Kdenlive is started with the add-on

// Starts Kdenlive with the add-on. The user's shortcut leads to the first one; the other one opens a project.
function writeLauncher(exe, plugins, project) {
  const cmd = path.join(HOME, project ? 'Open a project.cmd' : 'Kdenlive with Claude.cmd');
  const s = (x) => x.replace(/%/g, '%%');
  const own = path.relative(HOME, plugins); // from where the file is, so that a user's name in other letters is not in it
  const text = ['@echo off', 'chcp 65001 >nul', `set "QT_PLUGIN_PATH=${own.startsWith('..') || path.isAbsolute(own) ? s(plugins) : `%~dp0${s(own)}`}"`, `set "QT_QPA_GENERIC_PLUGINS=${PLUGINS}"`, 'echo started> "%~dp0started.txt"', `cd /d "${s(path.dirname(exe))}"`, `start "" "${s(exe)}" ${project ? `"${s(project)}"` : '%*'}`, ''].join('\r\n');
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

const secondsSince = (file) => (exists(file) ? (Date.now() - fs.statSync(file).mtimeMs) / 1000 : Infinity);

/** Start Kdenlive with the add-on. Answers what the user should hear about it. */
async function start(project, chat) {
  const notes = [];
  const exe = await findKdenlive();
  const plugins = installPlugins();
  fs.mkdirSync(HOME, { recursive: true });
  await setPanel(chat);
  fs.writeFileSync(path.join(HOME, 'kdenlive.json'), JSON.stringify({ exe }));
  fs.rmSync(started, { force: true });
  const direct = () => {
    fs.writeFileSync(started, 'started');
    spawn(exe, project ? [project] : [], { detached: true, stdio: 'ignore', cwd: path.dirname(exe), env: cleanEnv({ QT_PLUGIN_PATH: plugins, QT_QPA_GENERIC_PLUGINS: PLUGINS }) }).unref();
  };
  if (!WIN) {
    direct();
    return { notes };
  }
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
  spawn('explorer.exe', [project ? writeLauncher(exe, plugins, project) : cmd], { detached: true, stdio: 'ignore' }).unref();
  return { notes, direct };
}

/**
 * Wait until the Kdenlive that is starting has a project, asks something, or stands at its welcome screen.
 * What the user has already decided is answered there: a project to open, or the format of a new one.
 */
async function arrive(c, { from, project, fresh, direct, foreign, notes }) {
  let said = false; // a choice was made at the welcome screen
  let asks = 0; // since when a dialog is open
  let plain = 0;
  let looked = Date.now();
  for (; Date.now() - from < 55000; await sleep(300)) {
    if (!c) {
      c = instances().length ? await connect().catch(() => null) : null;
      // The add-on answers before there is any window. One that has a window without answering was opened another way.
      if (!c && foreign && Date.now() - looked > 3000) {
        const all = await running();
        plain = all.some((p) => p.window) ? plain + 1 : 0;
        looked = Date.now();
        if (!all.length) {
          // It was one that was just being closed.
          direct = await foreign();
          foreign = null;
          from = Date.now();
        }
        if (foreign && (plain > 1 || looked - from > 30000)) throw ordinary();
      }
      // Only if Explorer never ran the launcher: a slow computer must not end up with two Kdenlives.
      if (!c && direct && Date.now() - from > 12000 && !exists(started) && !(await running()).length) {
        direct();
        direct = null;
      }
      if (!c) continue;
    } else {
      try {
        c.info = await c.send('ping', {}, 10000);
      } catch (e) {
        if (e.code !== 'gone') continue; // building its main window
        throw new KdenliveError('gone', 'Kdenlive was closed again before a project was open. Ask the user what they saw.');
      }
    }
    const at = c.info.start;
    if (c.info.ready) return c;
    // On its very first start Kdenlive shows a window that checks the computer and closes by itself.
    asks = c.info.dialog ? asks || Date.now() : 0;
    if (asks && Date.now() - asks > 2000) return c;
    if (asks || !at?.waiting || said) continue;
    if (at.welcome && !project && !fresh) return c;
    if (at.crashed) notes.push('Kdenlive says that it was not closed properly last time. Nothing needs to be done about that. (Its Reset button would put all of the user\'s Kdenlive settings back; do not suggest it.)');
    const format = at.welcome && fresh ? await formatName(c, fresh) : null;
    said = await c.send('choose', at.welcome ? { file: project || '', format: format || '' } : {}).catch(() => false);
    if (said && format) fresh.made = true;
  }
  c?.close();
  throw new KdenliveError('slow_start', 'Kdenlive is still starting. The first start after switching the computer on can take more than a minute. Call this again: it goes on waiting for the same window.');
}

const ordinary = () => new KdenliveError('without_bridge', 'Kdenlive is already open, but it was started the ordinary way, without the Claude button. Ask the user to save and close it, then call this again. (Opening it from the "Kdenlive + Claude" desktop shortcut avoids this.)');

const bare = (name) => name.replace(/\\/g, '/').split('/').pop().replace(/\.kdenlive$/i, '').toLowerCase();
const manage = (c, name, ...args) => c.request('call', { object: 'projectmanager', name, args }, 60000);

// Another project in the window that is open. For a quarter of a second after it has opened one,
// Kdenlive crashes when it is given the next.
async function change(c, name, ...args) {
  await sleep(500);
  c.info = await c.send('ping', {}, 25000);
  await manage(c, name, ...args);
  c.info = await c.send('ping', {}, 25000);
}

// A new project in the window that is open. A format that is not in Kdenlive's list it only takes from a file.
async function begin(c, { file, ...want }) {
  const name = await formatName(c, want);
  if (!name && !file) throw new KdenliveError('refused', `Kdenlive has no ready format of ${describeFormat(want)}. Give path too, the file for the new project; then it can be made.`);
  await (name ? change(c, 'newFile(QString,bool)', name, false) : change(c, 'newFile(bool)', false));
  if (name) return;
  const copy = await snapshot(c);
  fs.writeFileSync(file, inFormat(fs.readFileSync(copy, 'utf8'), want));
  drop(copy);
  await change(c, 'openFile', file).catch(async (e) => {
    const d = e.code === 'dialog_open' && (await c.send('dialog'));
    if (d?.buttons?.length !== 1) throw e;
    await c.send('dialog_click', { button: d.buttons[0] }); // no question: it finds film rates such as 23.976 unusual
    await arrive(c, { from: Date.now() });
  });
}

/** Open Kdenlive, a project in it, or a new project: fresh = {w, h, num, den, file: where to save it}. */
export async function open({ project, fresh, said }) {
  if (project) {
    project = path.resolve(project);
    if (!exists(project)) throw new KdenliveError('no_file', `There is no project at ${project}. For a new one use kdenlive {do:"new", format, path}.`);
  }
  if (fresh?.file) {
    fresh.file = path.resolve(/\.kdenlive$/i.test(fresh.file) ? fresh.file : `${fresh.file}.kdenlive`);
    if (exists(fresh.file)) throw new KdenliveError('refused', `${fresh.file} already exists. Open it, or choose another name.`);
    fs.mkdirSync(path.dirname(fresh.file), { recursive: true });
  }
  const asked = Date.now();
  const chat = () => {
    const found = OWN ? null : callingChat(asked);
    return { ...found, brief: said || '' }; // Claude's own words, for a chat that is not kept here
  };
  let c = await connect().catch((e) => {
    if (e.code === 'not_connected' || e.code === 'gone') return null; // gone: being closed right now
    throw e;
  });
  const notes = [];
  const wasOpen = !!c?.info.ready;
  if (!wasOpen) {
    let direct;
    const launch = async () => {
      const begun = await start(project, chat());
      notes.push(...begun.notes);
      return begun.direct;
    };
    let foreign = null; // what to do when the one that is running, but does not answer, has ended
    if (!c) {
      const others = await running();
      // One that the launcher started a moment ago answers as soon as it can.
      const since = secondsSince(started);
      if (since < 90 && others.some((p) => p.age === null || Math.abs(p.age - since) < 15)) foreign = launch;
      if (!foreign) {
        if (others.some((p) => p.window !== false)) throw ordinary();
        if (others.length) notes.push('An older Kdenlive without any window is still running. It has nothing open; the user can end it in the Task Manager.');
        direct = await launch();
      }
    }
    c = await arrive(c, { from: Date.now(), project, fresh, direct, foreign, notes });
  }
  try {
    // By now the chat that asked has been written down, if it was not before.
    if (!OWN) await setPanel(chat());
    const other = project && bare(projectName(c)) !== bare(project);
    if (c.info.ready && !c.info.dialog && (project ? wasOpen || other : fresh && !fresh.made)) {
      if (c.info.modified && (other || fresh)) throw new KdenliveError('unsaved', 'The project that is open now has unsaved changes. Ask the user whether to save it first (kdenlive {do:"save"}).');
      await (project ? change(c, 'openFile', project) : begin(c, fresh)); // Kdenlive sees by itself if that file is open already
    }
    if (c.info.ready && fresh) {
      if (fresh.file && !exists(fresh.file) && !(await manage(c, 'saveFileAs(QString,bool,bool)', fresh.file, false, false))) notes.push(`Kdenlive could not save it as ${fresh.file}.`);
      c.info = await c.send('ping', {}, 25000);
      const { W, H, fps } = await projectInfo(c);
      if (W !== fresh.w || H !== fresh.h || Math.abs(fps - fresh.num / fresh.den) > 0.01) notes.push(`Careful: Kdenlive made it ${describeFormat({ w: W, h: H, num: fps })} instead of ${describeFormat(fresh)}.`);
    }
    return { c, notes };
  } catch (e) {
    c.close();
    throw e;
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
