# Kdenlive + Claude

Claude works inside the Kdenlive window you have open. Its chat sits at the right side of Kdenlive and works like the one in Claude Desktop. You write there, and Claude and its helpers do the work on your timeline, each with its own mouse pointer, while you watch or go on editing.

## Install (Windows)

1. Save your work and close Kdenlive.
2. Download [`download/kdenlive-claude.mcpb`](download/kdenlive-claude.mcpb).
3. In Claude Desktop, open **Settings > Extensions > Advanced settings > Install Extension…** and choose the file. (Double-clicking it, or dragging it into the Claude window, also works. In newer versions the page is under Settings > Desktop app > Extensions > Manage.) If you have an earlier version, this replaces it.
4. Leave the "Kdenlive program" box empty unless Claude later says it cannot find Kdenlive.
5. In a new chat in the **Code** tab, write: **Open Kdenlive.** Claude starts it with the chat beside it, and puts a **Kdenlive + Claude** shortcut on your desktop.

From then on, start Kdenlive with that shortcut. Opened the ordinary way, it has no Claude in it.

The chat uses the Claude Code that comes with Claude Desktop and your own Claude account. If it is not signed in yet, it shows a **Sign in** button once. If your computer has no Node.js, a copy (about 35 MB, checked against the makers' checksum) is fetched into `C:\Users\<you>\.kdenlive-claude` the first time.

If the install window closes without doing anything (a reported fault in some Microsoft Store versions of Claude): rename the file to end in `.zip`, extract it to a folder you will keep, and choose that folder with **Install Unpacked Extension** on the same page.

## The chat in Kdenlive

- It knows what was said in the chat you opened Kdenlive from, and it sees the timeline, your playhead and your selection with every message. Say "cut here" or "make this one slide in from the left".
- For a bigger job Claude starts helpers. Each has a name, a colour and a pointer, and a line in the chat that says what it is doing. You can stop one, or all of them.
- What is being written or drawn already shows on the timeline as an outline with its progress.
- Your connectors, plugins and skills work here as in Claude Desktop: the slider button beside the message box lists them, and lets you switch them on and off. "+" attaches files or the picture at the playhead.
- Before Claude does something outside Kdenlive, such as running a program or writing a file, a card asks you first.
- The model and how long it thinks are beside the send button. "Fast" is the quickest.
- What you write here is a chat of its own; Claude Desktop does not show it.

Things to ask for:

> Tighten this interview and take out the pauses, but let the music run on.
> Put an animated title here that says "First light".
> Lower the music while somebody is talking.
> Match the colours of all clips to this one.
> Cut the pictures on the beat of the music.
> Open the audio mixer and turn the second track down a little.

## What it can reach

Everything you can click in Kdenlive: the bin, monitors, mixer, effects, colour wheels, subtitles, notes, markers, title editor, project settings, render window and all the other panels. For cuts, titles, movement, sound and colour it has quicker ways than clicking:

- Movement, fades, zooms and titles use Kdenlive's own keyframes and titles, so you can change them by hand.
- Pauses in speech, the beat of music, loudness and the colours of clips are measured on your computer, not guessed.
- 14 ready-made styles for animated titles and graphics are drawn in a second or two. Only what Kdenlive cannot draw is made as a separate clip; that needs Microsoft Edge or Google Chrome, and is saved in a `claude_media` folder beside your project together with its source.

## Staying in charge

- **Claude: ready** next to Render means it is on. Click it to switch Claude off; it then cannot see or change anything. **Claude** beside it shows and hides the chat.
- Each request is one step in Undo, named "Claude: …" or with the helper's name. Ctrl+Z takes it back.
- Claude leaves locked tracks alone, so lock what must not change.
- Before its first change to a project, Claude keeps a copy in `C:\Users\<you>\.kdenlive-claude\backups`.
- If you switch to another project or sequence, Claude reads it afresh before changing anything. With two Kdenlive windows open, it stays with its own.
- Final films are for you to render; Claude renders short sections to check.

## Good to know

- Helpers and long thinking use more of your Claude plan than a plain chat. The chat shows when a limit comes near.
- Kdenlive itself can freeze if a project is saved while it is still reading in new clips. Claude waits for that; if you press Ctrl+S yourself, wait until the clips have their pictures.
- It works on the computer Kdenlive runs on, not from a phone or the website.
- For Kdenlive 25.12 to 26.12. Tested on Linux with 25.12.3 and 26.08.1, and with the Windows versions of 26.04.3 and 26.12.0 under Wine. Not yet tested on a real Windows computer, nor with a real Claude account in the chat.

## How it works

`bridge/` holds two small Qt plugins that Kdenlive loads when it starts from the shortcut; Kdenlive itself is not modified. `claudebridge` listens on a pipe only your user account can open and does the edits. `claudepanel` is the chat and the pointers; it runs the user's own Claude Code and never sees the sign-in. `server/` is the MCP server that Claude Desktop and the chat run; it turns requests into edits, checks what Kdenlive really did, and takes everything back if a step fails.

```
cd server && npm install && npm test     # unit tests
QT_DIR=<Qt 6.9 with gcc_64 and mingw_64> scripts/build-bridge.sh
node scripts/pack.mjs                    # makes download/kdenlive-claude.mcpb
node test/live.mjs                       # full check against a running, empty Kdenlive
node test/chat.mjs                       # a stand-in for the model, to try the chat without an account
```

Not made by or affiliated with Anthropic or the Kdenlive team. Licence: GPL-3.0-or-later.
