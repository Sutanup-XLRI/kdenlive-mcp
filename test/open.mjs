// Opens Kdenlive in the ways a user meets, with its welcome screen on:
//   node test/open.mjs [part of a check's name]
// It ENDS the Kdenlive that is running before each check, without saving. Needs one that was opened with the extension before.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(process.execPath, [process.env.KDENLIVE_MCP_SERVER || path.join(here, '../server/dist/index.mjs')], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
let buf = '';
let next = 0;
server.stdout.on('data', (d) => {
  buf += d;
  for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
    const r = JSON.parse(buf.slice(0, n));
    waiting.get(r.id)?.(r);
  }
});
const rq = (method, params) => new Promise((r) => (waiting.set(++next, r), server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: next, method, params }) + '\n')));
const kdenlive = async (args) => (await rq('tools/call', { name: 'kdenlive', arguments: args })).result.content.map((c) => c.text).join('\n');

const home = path.join(os.homedir(), '.kdenlive-claude');
const rc = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA, 'kdenliverc') : path.join(os.homedir(), '.config', 'kdenliverc');
const lock = path.join(os.tmpdir(), 'kdenlivelock');
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const pids = () => fs.readdirSync(path.join(home, 'instances')).map((f) => parseInt(f, 10)).filter(alive);

/** No Kdenlive runs, and the next one is to show its welcome screen; crashed: as after a crash. */
async function closed({ welcome = true, crashed = false } = {}) {
  for (const pid of pids()) process.kill(pid, 'SIGKILL');
  for (let i = 0; pids().length && i < 50; i++) await sleep(100);
  await sleep(500);
  let t = fs.readFileSync(rc, 'utf8').replace(/^showWelcome=.*\r?\n/gm, '');
  t = /^\[startup\]/m.test(t) ? t.replace(/^\[startup\]\r?\n/m, `$&showWelcome=${welcome}\n`) : `${t}\n[startup]\nshowWelcome=${welcome}\n`;
  fs.writeFileSync(rc, t);
  if (crashed) fs.writeFileSync(lock, '');
  else if (fs.existsSync(lock)) fs.unlinkSync(lock);
}

const passed = [];
const failed = [];
async function check(name, f) {
  if (process.argv[2] && passed.length && !name.includes(process.argv[2])) return; // the first makes the project the others open
  const t = Date.now();
  try {
    await f();
    passed.push(name);
    console.log(`ok   ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    failed.push(name);
    console.log(`FAIL ${name} (${Date.now() - t} ms): ${e.message.slice(0, 700)}`);
  }
}

const dir = path.join(os.homedir(), 'Videos', 'kdenlive-claude-test', `চিত্ত বিনিময় ${Date.now()}`, "it's 100% & (done)");
const file = path.join(dir, 'প্রথম ট্রেলার v1.kdenlive');
await rq('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });

await check('a new project from nothing', async () => {
  await closed();
  assert.match(await kdenlive({ do: 'new', format: '1080p60', path: file }), /a new project প্রথম ট্রেলার v1: 1920x1080, 60 fps/);
  assert.ok(fs.existsSync(file));
  assert.match(await kdenlive({ do: 'open', path: file }), /প্রথম ট্রেলার v1/, 'it is open already');
});
await check('a project, with Kdenlive closed', async () => {
  await closed();
  assert.match(await kdenlive({ do: 'open', path: file }), /প্রথম ট্রেলার v1: 1920x1080, 60 fps/);
});
await check('nothing given: say that the welcome screen waits', async () => {
  await closed();
  const said = await kdenlive({ do: 'open' });
  assert.match(said, /shows its welcome screen/);
  assert.doesNotMatch(said, /ordinary way/);
  assert.match(await kdenlive({ do: 'status' }), /shows its welcome screen/);
  assert.match(await kdenlive({ do: 'new' }), /Which format/);
  assert.match(await kdenlive({ do: 'open' }), /shows its welcome screen/);
  assert.match(await kdenlive({ do: 'open', path: file }), /প্রথম ট্রেলার v1: 1920x1080, 60 fps/);
});
await check('after a crash, a project', async () => {
  await closed({ crashed: true });
  assert.match(await kdenlive({ do: 'open', path: file }), /প্রথম ট্রেলার v1: 1920x1080, 60 fps[^]*not closed properly/);
});
await check('after a crash, nothing given', async () => {
  await closed({ crashed: true });
  assert.match(await kdenlive({ do: 'open' }), /shows its welcome screen \(with a line that it was not closed properly/);
  assert.match(await kdenlive({ do: 'new', format: 'vertical 30' }), /1080x1920 \(vertical\), 30 fps/);
});
await check('without the welcome screen', async () => {
  await closed({ welcome: false });
  assert.match(await kdenlive({ do: 'open' }), /an empty project .*fps/);
  assert.match(await kdenlive({ do: 'open', path: file }), /প্রথম ট্রেলার v1: 1920x1080, 60 fps/);
});
await check('without the welcome screen, after a crash', async () => {
  await closed({ welcome: false, crashed: true });
  assert.match(await kdenlive({ do: 'open' }), /an empty project .*fps/);
});
await check('one new project after another, formats Kdenlive does not know too', async () => {
  for (const [format, is] of [['square 25', /1080x1080 \(square\), 25 fps/], ['1080x1352 50', /1080x1352 \(vertical\), 50 fps/], ['4k 24', /3840x2160, 24 fps/], ['1920x800 23.976', /1920x800, 23.976 fps/], ['1080p60', /1920x1080, 60 fps/]]) {
    assert.match(await kdenlive({ do: 'new', format, path: path.join(dir, `${format}.kdenlive`) }), is);
  }
  assert.match(await kdenlive({ do: 'new', format: '1080x1354 50' }), /no ready format of 1080x1354/);
  assert.match(await kdenlive({ do: 'new', format: '1080p60', path: file }), /already exists/);
});
await check('a project that is not there', async () => {
  assert.match(await kdenlive({ do: 'open', path: path.join(dir, 'nothing.kdenlive') }), /There is no project at/);
});
await check('closed again while it waits', async () => {
  await closed();
  await kdenlive({ do: 'open' });
  for (const pid of pids()) process.kill(pid, 'SIGKILL');
  assert.match(await kdenlive({ do: 'open', path: file }), /প্রথম ট্রেলার v1: 1920x1080, 60 fps/);
});

console.log(`${passed.length} passed, ${failed.length} failed${failed.length ? `: ${failed.join(', ')}` : ''}`);
server.stdin.end();
process.exit(failed.length ? 1 : 0);
