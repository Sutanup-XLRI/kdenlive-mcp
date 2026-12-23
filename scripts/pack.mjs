// Build the server and put everything Claude Desktop installs into download/kdenlive-claude.mcpb.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = path.join(root, 'server');
const out = path.join(root, 'build', 'package');
const npm = (...a) => execFileSync('npx', a, { cwd: server, stdio: 'inherit' });

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'server'), { recursive: true });
fs.mkdirSync(path.join(root, 'download'), { recursive: true });
execFileSync('npm', ['run', '-s', 'build', '--', '--metafile=../build/meta.json'], { cwd: server, stdio: 'inherit' });
fs.copyFileSync(path.join(server, 'dist/index.mjs'), path.join(out, 'server/index.js'));
fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({ name: 'kdenlive', private: true, type: 'module' }) + '\n');
fs.cpSync(path.join(server, 'plugins'), path.join(out, 'plugins'), { recursive: true });
for (const f of ['manifest.json', 'icon.png']) fs.copyFileSync(path.join(root, 'package', f), path.join(out, f));
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(out, 'LICENSE'));

// The licences of the libraries inside server/index.js.
const inputs = Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'build/meta.json'), 'utf8')).inputs);
const libs = [...new Set(inputs.map((f) => f.match(/^node_modules\/(@[^/]+\/[^/]+|[^/]+)/)?.[0]).filter(Boolean))].sort();
const notices = libs.map((d) => {
  const dir = path.join(server, d);
  const file = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  return `${d.replace('node_modules/', '')}\n\n${file ? fs.readFileSync(path.join(dir, file), 'utf8').trim() : JSON.parse(fs.readFileSync(path.join(dir, 'package.json'))).license}`;
});
fs.writeFileSync(path.join(out, 'THIRD_PARTY.txt'), notices.join('\n\n----------------------------------------\n\n') + '\n');

const cli = ['-y', '@anthropic-ai/mcpb@2.1.2'];
npm(...cli, 'validate', path.join(out, 'manifest.json'));
npm(...cli, 'pack', out, path.join(root, 'download', 'kdenlive-claude.mcpb'));
