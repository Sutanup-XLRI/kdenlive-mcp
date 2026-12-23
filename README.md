# Kdenlive + Claude

Chat with Claude in Claude Desktop, and it edits in the Kdenlive window you have open while you keep working in it. Nothing to save and revert: changes appear at once.

## Install (Windows)

1. Download [`download/kdenlive-claude.mcpb`](download/kdenlive-claude.mcpb).
2. In Claude Desktop, open **Settings > Extensions > Advanced settings > Install Extension…** and choose the file. (Double-clicking it, or dragging it into the Claude window, also works. In newer versions the page is under Settings > Desktop app > Extensions > Manage.)
3. Leave the "Kdenlive program" box empty unless Claude later says it cannot find Kdenlive.
4. Save your work and close Kdenlive. In a new chat, write: **Open Kdenlive.** Claude starts it and puts a **Kdenlive + Claude** shortcut on your desktop.

From then on, start Kdenlive with that shortcut. Opened the ordinary way, it has no Claude button and Claude cannot reach it.

If the install window closes without doing anything (a reported fault in some Microsoft Store versions of Claude): rename the file to end in `.zip`, extract it to a folder you will keep, and choose that folder with **Install Unpacked Extension** on the same page.

## Use

- **Claude: ready** next to Render means it is on. Click it to switch Claude off; it then cannot see or change anything.
- Point at things: put the playhead somewhere or select a clip, and say "cut here" or "make this one slide in from the left".
- A coloured name tag shows on the timeline where Claude is working.
- Each request is one step in Undo, named "Claude: …". Ctrl+Z takes it back.
- If you switch to another project or sequence, Claude reads it afresh before changing anything. With two Kdenlive windows open, it stays with the one it started in.
- Before its first change to a project, Claude keeps a copy in `C:\Users\<you>\.kdenlive-claude\backups`.

Things to ask for:

> Show me what is on the timeline.
> Cut out 3:10 to 3:18 and close the gap.
> Give the selected clip a slow zoom towards the face, and fade the music down to -18 dB under it.
> Put a lower-third with "Name, Role" at 0:12, sliding in from the left.
> Make an animated map route for 5 seconds, with a transparent background, on V2.

Movement, fades, zooms and titles use Kdenlive's own keyframes and titles, so they cost little and you can change them by hand. Only what Kdenlive cannot draw is made as a separate clip; that needs Microsoft Edge or Google Chrome, and is saved in a `claude_media` folder beside your project together with its source.

## Limits

- It works in Claude Desktop on the computer Kdenlive runs on, not from a phone or the website.
- An ordinary chat is one Claude. It can do several jobs at once, but separate named agents need Claude Code or Cowork.
- Claude leaves locked tracks alone, so lock what must not change.
- Final films are for you to render; Claude renders short sections to check.
- Kdenlive 25.12 to 26.12. Tested with the real Windows builds of 25.12.3, 26.04.3, 26.08.3 and 26.12.0 running under Wine, and on Linux with 26.08.3 and 26.12.0. Not yet tested on a real Windows computer or inside Claude Desktop itself.

## How it works

`bridge/` is a small Qt plugin that Kdenlive loads when it starts from the shortcut; Kdenlive itself is not modified. It listens on a pipe only your user account can open. `server/` is the MCP server that Claude Desktop runs; it turns requests into edits, checks what Kdenlive really did, and takes everything back if a step fails.

```
cd server && npm install && npm test     # unit tests
QT_DIR=<Qt 6.9 with gcc_64 and mingw_64> scripts/build-bridge.sh
node scripts/pack.mjs                    # makes download/kdenlive-claude.mcpb
node test/live.mjs                       # full check against a running, empty Kdenlive
```

Licence: GPL-3.0-or-later.
