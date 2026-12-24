# What was tested for 1.2, and how

The question behind it: what can go wrong on an ordinary computer, where Kdenlive is set up as its user likes it, the films come from a phone, and nobody closes programs in the right order?

Four copies of Kdenlive were used: 25.12.3 and 26.08.1 on Linux, 26.04.3 and 26.12.0 as the Windows programs under Wine. The Windows ones ran on a copy of a typical laptop: Windows 10, a screen of 1536x864, a user name with a space, the welcome screen on, a vertical 25 fps format as the usual one, and an old and a new Claude Code side by side. **Wine is not Windows, and Claude Desktop was a stand-in with the same kind of windows.** What only a real PC can show is at the end.

| What could go wrong | Check | Result |
|---|---|---|
| Kdenlive waits at its welcome screen, after a crash, after an update, or was opened the ordinary way | `test/open.mjs`, 10 ways to open | 10 of 10 in all four versions, also with Kdenlive in German |
| The welcome window is closed and Kdenlive goes on running unseen | closed with Alt+F4 and with its X | ends within a second |
| A new film gets the usual format instead of the one it needs | `new` asks for the format, also ones Kdenlive does not know (1080x1352 at 50, 1920x800 at 23.976) | correct |
| Animating a title a second time fails | 24 animations in a row on one title, clips of 1 to 50 frames, Kdenlive's built-in effects on and off | no failure |
| A failed edit leaves titles and files behind | four edits that fail at different points | bin and folder as before |
| Editing in general | `test/live.mjs edits`, 20 checks | 20 of 20 in both Linux versions, in German, and on a computer three times overloaded |
| Pictures, titles, graphics | `test/live.mjs pictures`, 5 checks | 5 of 5 |
| Menus, panels, dialogs | `test/live.mjs window`, 9 checks | 9 of 9 |
| Films from a phone: upright, uneven frame rate, 10 bit | `test/live.mjs pc` | correct |
| Names in Bengali, with `%`, `#`, `&`, quotes and spaces | the same | correct |
| Pictures of 48 megapixels, WebP, see-through PNG | the same | correct |
| An hour of speech with 360 pauses | the same | one edit, about a minute (was 74 s) |
| A film of 400 clips | the same | read in a quarter of a second |
| A film file that was moved or deleted | project with a missing file | Kdenlive's question is passed on, with the names of the files |
| 4K films with light copies (proxies) | edits while the copy is made and after | correct |
| Fonts by name and weight | six weights of Montserrat | correct |
| Kdenlive is closed, or crashes, in the middle of an edit | Alt+F4, and the program killed | the edit is finished before Kdenlive asks to save; after a crash the answer comes within half a second |

## Found and fixed on the way

- Pauses were not heard in recordings that had been cleaned of all noise.
- While Kdenlive used a light copy of a film, or played it faster, the film appeared under the name of the copy.
- Words a tool does not know were passed over in silence, so an edit could look done and not be. They are refused now.
- Opening a second project a moment after the first makes Kdenlive itself crash (all versions). The add-on waits half a second.
- A plain Kdenlive opened right after one with Claude was taken for that one, for up to a minute.
- On the very first start, Kdenlive's window that checks the computer was taken for a question.

## Only a real PC can show

- Claude Desktop itself: how narrow its window can be, and whether it opens a chat in a window of its own as its guide says.
- The desktop shortcut (PowerShell does not run in Wine).
- Drawn graphics with Microsoft Edge or the full Google Chrome.
- A signed-in Claude in the chat inside Kdenlive.
