// Finding Kdenlive, starting it with the bridge, and running the tools it ships with.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, KdenliveError, connect, instances } from './bridge.mjs';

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

// Kdenlive must be able to read the plugin outside Claude's own (possibly sandboxed) folder,
// and a running Kdenlive keeps its copy locked, so every build gets a folder of its own.
export function installBridge() {
  const name = WIN ? 'claudebridge.dll' : 'claudebridge.so';
  const rel = path.join('plugins', WIN ? 'win32' : 'linux', 'generic', name);
  const src = [path.join(here, rel), path.join(here, '..', rel)].find(exists);
  if (!src) throw new KdenliveError('broken_install', 'The bridge plugin is missing from the extension. Reinstall it.');
  const data = fs.readFileSync(src);
  const dir = path.join(HOME, 'bridge', crypto.createHash('sha256').update(data).digest('hex').slice(0, 12));
  const dst = path.join(dir, 'generic', name);
  if (!exists(dst) || fs.statSync(dst).size !== data.length) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, data);
  }
  return dir;
}

function writeLauncher(exe, plugins) {
  const cmd = path.join(HOME, 'Kdenlive with Claude.cmd');
  const text = ['@echo off', 'chcp 65001 >nul', `set "QT_PLUGIN_PATH=${plugins}"`, 'set "QT_QPA_GENERIC_PLUGINS=claudebridge"', 'echo started> "%~dp0started.txt"', `cd /d "${path.dirname(exe)}"`, `start "" "${exe}" %*`, ''].join('\r\n');
  fs.writeFileSync(cmd, text);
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
  for (const k of Object.keys(env)) if (/^(ELECTRON_|NODE_|CHROME_)/i.test(k)) delete env[k];
  return env;
}

export async function open(project) {
  if (project && !exists(project)) throw new KdenliveError('no_file', `There is no project at ${project}.`);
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
    const plugins = installBridge();
    fs.mkdirSync(HOME, { recursive: true });
    fs.writeFileSync(path.join(HOME, 'kdenlive.json'), JSON.stringify({ exe }));
    const started = path.join(HOME, 'started.txt'); // written by the launcher
    const env = { QT_PLUGIN_PATH: plugins, QT_QPA_GENERIC_PLUGINS: 'claudebridge' };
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
    if (!c) throw new KdenliveError('slow_start', 'Kdenlive was started but has not finished opening. If it shows its welcome screen or a question, the user has to choose there first. Then try again.');
  }
  try {
    for (let i = 0; i < 40 && !c.info.ready && !c.info.dialog; i++) {
      await sleep(500);
      c.info = await c.send('ping', {}, 25000);
    }
    if (project) {
      if (c.info.modified) throw new KdenliveError('unsaved', 'The project that is open now has unsaved changes. Ask the user whether to save it first (kdenlive {do:"save"}).');
      await c.request('call', { object: 'projectmanager', name: 'openFile', args: [project] }, 60000);
      c.info = await c.send('ping', {}, 25000);
    }
    return { info: c.info, notes };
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
