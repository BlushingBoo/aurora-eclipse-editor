# aurora-eclipse-editor

Web editor for Aurora Eclipse charts, for phones, tablets and desktops. It opens and saves the same `.gz` charts as the desktop editor, [MMW4A](https://github.com/mUsman2003/MikuMikuWorld), and they play on [sonolus-esm-engine](https://github.com/NonSpicyBurrito/sonolus-esm-engine).

Charts and songs stay in the browser. Nothing is uploaded.

## Run it

Needs Node 22 or newer.

```sh
npm ci
npm run dev      # local server with live reload
npm test         # save format and editing rules
npm run build    # type check, then a static site in dist/
```

`dist/` works from any static host or subfolder. Serve it over HTTPS: browsers only allow video export there.

## Where things are

| Folder | What it does |
| --- | --- |
| `src/model` | Chart model, `.gz` reader and writer, sublayer baking, tempo, statistics |
| `src/editor` | Undoable edits, modifiers, clipboard, selection |
| `src/timeline` | Drawing the lane field, mouse and touch input |
| `src/audio` | Playback, hit sounds, MP3 cutter |
| `src/timing` | Timing editor: tempo sections, spectrogram |
| `src/tempoDetect` | Beat and tempo detection from Next SEKAI Editor. Its model is in `public/tempo-detect` and loads on first use |
| `src/live` | Charting together |
| `src/preview` | Bowl preview, video export |
| `src/ui` | Layout, fan-out buttons, panels, keyboard |
| `src/i18n` | `*.json` comes from MMW4A (`scripts/import-desktop-strings.mjs`), `web.ts` holds the web-only strings |
| `src/store` | Settings, autosave, recent charts, songs |

## Lanes

The code uses Sonolus lanes everywhere: 0 is the center, -4 to 4 are the real lanes, half steps are sublanes, and ±5 and ±6 are for modifier objects. MMW4A's internal numbers are `sonolusLane * 2 + 8`.

The web editor also saves a `lane` on waypoints, BPM changes and time signatures. Files without one put them on -6, 6 and 5.

## Controls

On touch, one finger edits and two fingers scroll or zoom. In the strips on both sides of the lanes (the settings can leave out one) a drag scrolls along with the finger and a tap moves the playback cursor. While one strip is being dragged, tapping the other moves the cursor too, also during playback. Tapping the strip twice brings up a map of the whole chart with its waypoints. The next drag, anywhere on the timeline, races through the chart at one steady speed: up is towards the end, and the map runs to the end of the song or the last note, whichever is later. Touching the bar on the left of the map jumps right to that point instead and stays with the finger, and tapping a waypoint's name goes to that waypoint. The playback cursor comes along when the finger lifts. A tap anywhere else puts the map away unused. Dragging three fingers does the same without the double tap. Press a button, slide to a choice and let go; a plain tap keeps the choices open. To use a modifier, hold it with one thumb and tap notes with the other hand. Dragging a note moves it also while a modifier is active, and a selection box goes by the modifier that is active when the finger lifts (the settings can make that when it starts). While a choice of the selection button or the reset of any other button is active, a box can begin in the strips as well, and a second finger dragging the other strip scrolls without ending it. Tapping the tool button twice goes back to the select tool. Letting go on a choice keeps it for the next note or box and leaves the selection alone, while tapping the button and then the choice changes the selection. The settings can turn that around, have both or neither change the selection, choose which of the two leaves a modifier on, and keep a modifier on until it is tapped again or never keep it. The sound button also opens the sounds that new notes start with, and its reset puts those on notes that are already there. So does tapping the button a second time, or holding it while tapping notes.

As in MMW4A, the timeline is spaced by time: the cursor moves at the same speed at any tempo, and a faster tempo puts the beats closer together. While a tempo change is dragged, everything stays in place until it is let go.

While the song is not playing, tapping the timeline, placing or dragging notes and stepping with the arrow keys lets a moment of the song be heard at that spot. The settings turn that off, and the playback settings also set how long it lasts.

Bluetooth headphones play everything late, music and sounds alike, and browsers often do not know by how much. The playback settings can make the picture wait for the sound, and find the delay by tapping along to clicks.

The keyboard follows MMW4A. Modifier keys act right away on the note under the mouse or on the selection, unless the settings say that modifiers change it by "Neither": then, as in MMW4A, a key has to be held while clicking a note, placing one or drawing a box. In addition, `0` picks the waypoint tool, Page Up and Page Down jump between waypoints, and `` ` `` shows all layers where the browser keeps Ctrl+Tab for itself.

Charts do not contain their song. "Download song" in the menu at the top left saves the open one as a file, if it came from a level, from someone else or from cutting. It is not there for a song that was opened from a file, or was downloaded before.

## Load from Sonolus

A link to the editor can open a level right away: `?level=131` for level 131 on coconut.sonolus.com, or `?level=` followed by any level link, such as `?level=https://coconut.sonolus.com/aurora-eclipse/levels/coconut-aurora-eclipse-131`. "Copy editor link" in the "Load from Sonolus" panel makes them.

Sonolus servers do not let other websites read them, so the editor fetches levels through a small function on its own host, [api/sonolus.js](api/sonolus.js). Vercel runs it as it is, `npm run dev` and `npm run preview` do too. On a host that only serves files the editor explains how to fetch a level by hand. The function only reaches `sonolus.com` and its subdomains; the environment variable `SONOLUS_HOSTS` adds more, separated by commas.

## Chart together

Up to eight people can edit one chart at the same time ("Chart together" in the menu at the top left). Whoever has the invite link, `?live=…`, can edit, by opening it or by pasting it into that menu. The same menu holds all settings for it.

- [api/live.js](api/live.js) keeps the shared charts in a Postgres database, which it finds through `DATABASE_URL`. `cursor-app.json` asks the host for one. The tables make themselves. `npm run dev` and `npm run preview` use a database in memory instead.
- There are no open connections. Each browser asks for news over plain HTTP: about once a second (0.2 to 2 seconds, as everyone likes) while someone else is there and something happens, every 3 seconds when nothing does, every 6 seconds when alone for a while, and every 10 seconds from a tab in the background.
- Whoever shares a chart is its host, marked with a crown. Only the host can change the song, which the server makes sure of, open another chart for everyone, hand the role to someone else and remove people. When the host leaves, or is away for ten minutes, the role goes to the first of the others in the list.
- Another chart travels as one big edit that removes everything from the old one. Everyone is offered the old chart as a file, and then its song unless they have that as a file already. The old chart is also under Open Recent. When the host only changes the song, the others are offered the chart with the song from before in the same way.
- Someone who was removed cannot come back while the room exists. The server remembers a key from their browser and a hash of their internet address for that. The address of the host is never blocked as a whole, so two people in one home only lose the browser that was removed. Programs without such a key, like MMW4A 5.2.0, are all kept out from the address that one of them was removed from. An address that changes from one request to the next is that of a proxy, and is not used. People on a shared address may be locked out along with someone.
- Every browser keeps the chart from before each of the others began to change it. When removing someone, the host can go back to that. This asks nothing more of the server.
- The chat in the bottom left corner sends its messages along with the edits, so it needs no requests of its own. They lie in the database with the edits. Whoever joins later sees them until the chart gets saved anew, every 400 edits or so; everyone else keeps the last 200 with their copy of the chart.
- Songs never go through the server. Browsers hand them to each other directly over WebRTC. Where a network does not allow that, the editor asks for the file.
- A room that nobody has used for 7 days is deleted when the next one is made.
- [src/live/change.ts](src/live/change.ts) describes how edits are merged. Everyone applies the same edits in the same order, so everyone ends up with the same chart. `ROUNDS=2500 npx vitest run tests/live.test.ts --testTimeout 600000` tries it with a lot more random edits than usual.

## License

Copyright © 2026 BlushingBoo. This program is free software under the GNU Affero General Public License, version 3 or later, see [LICENSE](LICENSE). Whoever hosts a changed version has to offer its source to the people using it; the menu links to this repository for that. Versions up to commit 5810413 were MIT licensed. The images and sounds in `public/res` come from MMW4A releases and are not covered by it.

Full license texts are in [THIRD_PARTY.md](THIRD_PARTY.md). The save format and sublayer baking are translated from MMW4A (MIT, © 2022 Crash5b and contributors). The timing editor follows [Next SEKAI Editor](https://github.com/qwewqa/next-sekai-editor-experiments) (MIT, © 2025 NonSpicyBurrito and contributors). Beat detection is that editor's, code and model alike (AGPL-3.0-or-later, © 2026 Kyle Chang). The preview follows sonolus-esm-engine (MIT, © 2026 NonSpicyBurrito). MP3 encoding uses [lamejs](https://github.com/shijinyu/lamejs) (LGPL-3.0), MP4 files are written by [mp4-muxer](https://github.com/Vanilagy/mp4-muxer) (MIT).
