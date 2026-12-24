// The user's own Claude window beside Kdenlive. Claude Desktop can show a chat in a window of its own, and
// the part inside Kdenlive (bridge/beside.h) puts that window next to it and keeps the two together.
import { OWN } from './bridge.mjs';
import { ask, watched } from './crew.mjs';

let told = null; // the Kdenlive for which this chat has heard it

/** What the Claude that works in Kdenlive should know about it: once, and again when it opens Kdenlive. */
export async function beside(again) {
  if (OWN || process.platform !== 'win32' || !watched() || (told === watched() && !again)) return '';
  told = watched();
  const at = await ask({ do: 'beside' }, 2000);
  if (at?.state !== 'waiting') return '';
  return [
    'This chat belongs beside Kdenlive, in a window of its own, so that the user keeps their main Claude window for other chats. Kdenlive waits for that window and puts it at its side.',
    'If you have a tool that opens a session in a new window (its name has open_session in it), use it for this chat now.',
    'If not, tell the user in one sentence: hold Ctrl and click this chat in the list on the left (or right-click it, Open in, New window).',
    at.windows > 1 ? 'If this chat has a window of its own already, they choose it under "Claude chat" in Kdenlive\'s toolbar.' : '',
    'Do not wait for it: the work in Kdenlive can start.',
  ].filter(Boolean).join(' ');
}
