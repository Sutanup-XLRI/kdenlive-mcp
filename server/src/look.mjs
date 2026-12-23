// Seeing the picture and rendering pieces, with the melt and ffmpeg that ship with Kdenlive.
// Works from a copy of the project, so the user's playhead and playback are left alone.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { KdenliveError } from './bridge.mjs';
import { drop, projectFolder, projectInfo, readTimeline, snapshot } from './project.mjs';
import { run, scratch, tool, videosFolder } from './launch.mjs';
import { fmt, toFrames } from './time.mjs';

const refuse = (m) => {
  throw new KdenliveError('refused', m);
};

export async function frames(c, times, width) {
  const { fps, W } = await projectInfo(c);
  const end = Math.max(0, ...(await readTimeline(c)).items.map((i) => i.end));
  const at = times.map((t) => toFrames(t, fps));
  const beyond = at.find((f) => f < 0 || f >= end);
  if (beyond !== undefined) refuse(`${fmt(beyond, fps)} is outside the timeline, which ends at ${fmt(end, fps)}.`);
  // scale, not width/height: with those, the renderer squeezes the picture and adds side bars.
  const scale = Math.min(1, (width ?? (at.length > 1 ? 480 : 768)) / W);
  const id = crypto.randomUUID();
  const project = await snapshot(c, { keep: true });
  const melt = tool(c.inst, 'melt');
  const shots = at.map((_, i) => scratch(`${id}-${i}.png`));
  const sheet = scratch(`${id}.jpg`);
  try {
    const one = (i) =>
      run(melt, ['-silent', project, `in=${at[i]}`, `out=${at[i]}`, '-consumer', `avformat:${shots[i]}`, 'vcodec=png', 'f=image2', 'an=1', 'real_time=-1', `scale=${scale.toFixed(6)}`, 'progressive=1'], { timeout: 45000 });
    const queue = at.map((_, i) => i);
    await Promise.all(
      Array.from({ length: Math.min(3, at.length) }, async () => {
        for (let i; (i = queue.shift()) !== undefined; ) {
          await one(i);
          if (!fs.existsSync(shots[i])) refuse(`Kdenlive's renderer gave no picture at ${fmt(at[i], fps)}.`);
        }
      }),
    );
    const cols = at.length === 1 ? 1 : at.length <= 4 ? 2 : 3;
    const steps = (n, v) => (n ? Array(n).fill(v).join('+') : '0');
    const layout = shots.map((_, i) => `${steps(i % cols, 'w0')}_${steps(Math.floor(i / cols), 'h0')}`).join('|');
    const filter = at.length === 1 ? ['-vf', 'format=yuvj420p'] : ['-filter_complex', `xstack=inputs=${at.length}:layout=${layout}:fill=black,format=yuvj420p`];
    await run(tool(c.inst, 'ffmpeg'), ['-y', '-v', 'error', ...shots.flatMap((s) => ['-i', s]), ...filter, '-frames:v', '1', '-q:v', '4', sheet]);
    return { data: fs.readFileSync(sheet).toString('base64'), mimeType: 'image/jpeg', text: at.length === 1 ? `Picture at ${fmt(at[0], fps)}` : `Left to right, top to bottom: ${at.map((f) => fmt(f, fps)).join(', ')}` };
  } finally {
    drop(project);
    for (const f of [sheet, ...shots]) fs.rmSync(f, { force: true });
  }
}

export function freeName(dir, name, ext) {
  fs.mkdirSync(dir, { recursive: true });
  const base = String(name).replace(/[^\p{L}\p{M}\p{N} _.-]/gu, '').trim() || 'clip';
  for (let n = 1; ; n++) {
    const f = path.join(dir, `${base}${n > 1 ? ` ${n}` : ''}${ext}`);
    if (!fs.existsSync(f)) return f;
  }
}

export const mediaFolder = (c) => (projectFolder(c) ? path.join(projectFolder(c), 'claude_media') : path.join(videosFolder(), 'Kdenlive Claude'));

// Work that may outlast one tool call: answer when it is done, or after 45 s say it goes on.
const jobs = [];
export async function background(what, work) {
  const job = { what, started: Date.now(), done: false };
  job.promise = work().then(
    (text) => Object.assign(job, { done: true, text }),
    (error) => Object.assign(job, { done: true, error }),
  );
  jobs.push(job);
  let timer;
  await Promise.race([job.promise, new Promise((r) => (timer = setTimeout(r, 45000)))]);
  clearTimeout(timer);
  if (job.error) throw job.error;
  return describeJob(job);
}
const describeJob = (j) => (!j.done ? `Still working on ${j.what} (${Math.round((Date.now() - j.started) / 1000)} s so far). It finishes by itself; check with kdenlive {do:"render_status"}.` : j.error ? `Failed: ${j.what}: ${j.error.message}` : j.text);
export const renderStatus = () => (jobs.length ? jobs.slice(-10).map(describeJob).join('\n') : 'Nothing has been rendered in this session.');

export async function render(c, { from, to, file, height }) {
  const { fps, H } = await projectInfo(c);
  const end = Math.max(0, ...(await readTimeline(c)).items.map((i) => i.end));
  if (!end) refuse('The timeline is empty.');
  const a = from === undefined ? 0 : toFrames(from, fps);
  const b = Math.min(end, to === undefined ? end : toFrames(to, fps));
  if (!(b > a && a >= 0)) refuse('render needs from < to, inside the timeline.');
  const out = file ? path.resolve(file) : freeName(mediaFolder(c), `render ${fmt(a, fps)}-${fmt(b, fps)}`.replace(/:/g, '.'), '.mp4');
  if (fs.existsSync(out)) refuse(`${out} already exists; choose another name.`);
  if (!/\.mp4$/i.test(out)) refuse('The file name has to end in .mp4.');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const scale = Math.min(1, (height ?? H) / H);
  const project = await snapshot(c, { keep: true });
  const args = ['-silent', project, `in=${a}`, `out=${b - 1}`, '-consumer', `avformat:${out}`, 'vcodec=libx264', 'preset=veryfast', 'crf=19', 'pix_fmt=yuv420p', 'acodec=aac', 'ab=192k', 'movflags=+faststart', 'real_time=-2', ...(scale < 1 ? [`scale=${scale.toFixed(6)}`] : [])];
  return background(`the render of ${fmt(a, fps)}–${fmt(b, fps)}`, async () => {
    try {
      await run(tool(c.inst, 'melt'), args, { timeout: 3600000 });
    } finally {
      drop(project);
    }
    if (!fs.existsSync(out) || !fs.statSync(out).size) refuse(`Kdenlive's renderer made no file at ${out}.`);
    return `Rendered ${fmt(a, fps)}–${fmt(b, fps)} to ${out} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB).`;
  });
}
