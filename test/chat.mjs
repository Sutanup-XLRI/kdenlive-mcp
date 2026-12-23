// Tries the chat beside Kdenlive without a Claude account. Claude Code, the server, the add-ons and
// Kdenlive are the real ones; only the model is a stand-in that answers from the script below.
//
//   node test/live.mjs edits                      once, to have the test clips, then a new project
//   node test/chat.mjs [port] [test-media folder as Kdenlive sees it]
//
// Start Kdenlive with ANTHROPIC_BASE_URL=http://127.0.0.1:<port> and any ANTHROPIC_API_KEY, and write
// in the chat what the script listens for: "lay it out", then "tighten it", "opening card",
// "long job" (time to press Stop), "list the folder", "write a note", "two questions".
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const port = Number(process.argv[2]) || 8911;
const media = process.argv[3] || path.join(os.homedir(), '.kdenlive-claude', 'test-media');
const file = (name) => media + (media.includes('\\') ? '\\' : '/') + name;

let calls = 0;
const text = (t) => ({ type: 'text', text: t });
// `pace`: milliseconds between two small pieces of the call, as a model writes it.
const use = (name, input, pace = 25) => ({ type: 'tool_use', id: `toolu_${String(++calls).padStart(8, '0')}`, name, input, pace });
const kdenlive = (name, input, pace) => use(`mcp__kdenlive__${name}`, input, pace);
const edit = (label, ops, agent, pace) => kdenlive('edit', { label, ...(agent ? { agent } : {}), ops }, pace);
const helper = (type, description) => use('Agent', { description, subagent_type: type, prompt: `Your name: ${description.split(':')[0]}. Do it.` });

// What each helper does, answer by answer.
const HELPERS = {
  Cuts: [
    () => [text('Taking the slow bits out. '), edit('Tighten the interview', [{ do: 'remove', from: 2, to: 3 }, { do: 'remove', from: 5, to: 6 }], 'Cuts')],
    () => [edit('Soft change between the clips', [{ do: 'crossfade', clip: 'V1@3', length: 0.8 }], 'Cuts')],
    () => [text('Took two seconds out and softened a cut.')],
  ],
  Titles: [
    () => [text('Title first. '), edit('Opening title', [{ do: 'title', text: 'FIRST LIGHT', at: 0.4, length: 3, size: 150, position: 'center', animate: { in: 'bottom+fade', out: 'fade' } }], 'Titles')],
    () => [edit('Place name', [{ do: 'title', text: 'Old harbour, 6 pm', at: 5, length: 3, position: 'lower-third', box: '#d97757', animate: { in: 'left+fade', out: 'fade' } }], 'Titles')],
    () => [text('Two titles are in.')],
  ],
  Sound: [
    () => [edit('Music under the talking', [{ do: 'volume', clip: 'A2@1', db: [[0, -4], [2, -14], [7, -14], [8, -6]] }], 'Sound')],
    () => [edit('Fade the music', [{ do: 'fade', clip: 'A2@1', in: 1, out: 1 }], 'Sound')],
    () => [text('The music sits lower under the talking.')],
  ],
};

// What Claude does, answer by answer, when a message matches.
const SCRIPT = [
  [/lay it out/i, () => [text('Laying the clips out now. '), edit('Lay out the clips', [{ do: 'place', file: file('interview one.mp4'), track: 'V1', at: 0 }, { do: 'place', file: file('b-roll.mp4'), track: 'V1', at: 'end' }, { do: 'place', file: file('music.mp3'), track: 'A2', at: 0, length: 10 }])], () => [text('Both clips are on **V1**, one after the other, with the music under them.')]],
  [/tighten it/i, () => [text('Three things at once.'), helper('cuts', 'Cuts: tighten 0:00-0:08'), helper('motion', 'Titles: opening and place name 0:00-0:08'), helper('sound', 'Sound: music under the talking 0:00-0:10')], () => [kdenlive('look', { at: [2, 6] })], () => [text('Done. It is two seconds shorter, has two titles, and the music makes room.\n\n- One cut is now a soft change.\n- Double-click a title to change its words.')]],
  [/opening card/i, () => [text('Opening title coming. '), kdenlive('graphic', { name: 'First light', at: 1, duration: 4, style: 'cinematic', text: 'First light', sub: 'A short film' })], () => [text('The opening title is on an upper track from 0:01 to 0:05.')]],
  [/long job/i, () => [text('Four names, one after another. '), edit('Four names', ['Old harbour', 'Fish hall', 'Night market', 'Last ferry'].map((t, i) => ({ do: 'title', text: t, at: 1 + i * 3, length: 2 })), '', 330)], () => [text('All four are in.')]],
  [/list the folder/i, () => [text('I will look at the folder first. '), use('Bash', { command: 'ls', description: 'List the folder' })], () => [text('Seen.')]],
  [/write a note/i, () => [use('Write', { file_path: path.join(os.tmpdir(), 'notes for the cut.md'), content: '# Notes\n\n- Shorter opening\n' })], () => [text('Saved.')]],
  [/two questions/i, () => [text('Two things before I start. '), use('AskUserQuestion', { questions: [
    { question: 'Which mood should the ending have?', header: 'Ending', multiSelect: false, options: [{ label: 'Calm', description: 'A slow fade to black' }, { label: 'Big', description: 'A title on the last beat' }] },
    { question: 'Which texts do you want?', header: 'Texts', multiSelect: true, options: [{ label: 'Opening title', description: 'Centred' }, { label: 'Credits', description: 'Three lines at the end' }] },
  ] })], () => [text('Good, then I know what to do.')]],
];

/** The next answer: which line of the script, and how many steps of it are done already. */
function answer(request) {
  const parts = (m) => (Array.isArray(m.content) ? m.content : [text(m.content)]);
  let done = 0;
  let said = '';
  for (const m of [...request.messages].reverse()) {
    if (m.role !== 'user') continue;
    if (parts(m).some((p) => p.type === 'tool_result')) done++;
    else {
      said = parts(m).filter((p) => p.type === 'text' && !/^<(system-reminder|kdenlive-now)/.test(p.text)).map((p) => p.text).join('\n');
      break;
    }
  }
  const step = (steps) => (steps[done] ?? steps.at(-1))();
  if (JSON.stringify(request.system ?? '').includes('You are one of several helpers')) return step(HELPERS[Object.keys(HELPERS).find((h) => said.includes(h))] ?? HELPERS.Cuts);
  const line = SCRIPT.find(([when]) => when.test(said));
  return line ? step(line.slice(1)) : [text('Tell me what you would like to change.')];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pieces = (s, n) => s.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g')) ?? [];

http
  .createServer((q, a) => {
    let body = '';
    q.on('data', (d) => (body += d));
    q.on('end', async () => {
      const url = q.url.split('?')[0];
      a.setHeader('content-type', 'application/json');
      if (url.endsWith('/count_tokens')) return a.end(JSON.stringify({ input_tokens: Math.round(body.length / 4) }));
      if (q.method !== 'POST' || !url.endsWith('/v1/messages')) return a.end('{"data":[]}');
      const request = JSON.parse(body);
      const blocks = answer(request);
      const stop = blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
      const message = { id: `msg_${Date.now()}_${++calls}`, type: 'message', role: 'assistant', model: request.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } };
      if (!request.stream) return a.end(JSON.stringify({ ...message, content: blocks.map(({ pace, ...b }) => b), stop_reason: stop }));
      a.setHeader('content-type', 'text/event-stream');
      const send = (type, more) => a.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
      send('message_start', { message });
      for (const [index, b] of blocks.entries()) {
        const { pace = 6, ...block } = b;
        const call = block.type === 'tool_use';
        send('content_block_start', { index, content_block: call ? { ...block, input: {} } : { type: 'text', text: '' } });
        for (const p of pieces(call ? JSON.stringify(block.input) : block.text, call ? 14 : 8)) {
          send('content_block_delta', { index, delta: call ? { type: 'input_json_delta', partial_json: p } : { type: 'text_delta', text: p } });
          await sleep(pace);
        }
        send('content_block_stop', { index });
      }
      send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 50 } });
      send('message_stop', {});
      a.end();
    });
  })
  .listen(port, '127.0.0.1', () => console.log(`The stand-in for Claude listens at http://127.0.0.1:${port}`));
