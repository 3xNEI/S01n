# Music Focus

A tiny Windows 10/11 app with one button: **♪ Go to what's playing**.
Press it and whatever is making sound comes to the front: Spotify, a game, a video
call, or the exact browser tab, even a hidden one buried among 50 others.

Built for two situations:

- **"Where's my music?"** Jump straight back to the player or tab.
- **"What is making that noise?!"** A looping sound you can't find. The button tells
  you which program it is and brings it forward. If the sound comes from something with
  no window, it names the program and offers a **Mute it** link, so you don't have to reboot.

## Use it

1. Download `MusicFocus.exe` and put it anywhere (e.g. `Documents\Apps`). There's nothing
   to install; it runs on the .NET Framework that already ships with Windows.
2. Double-click it. The first time, Windows SmartScreen may say *"Windows protected your PC"*
   because the app isn't code-signed: click **More info → Run anyway**.
3. Optional: right-click its taskbar icon → **Pin to taskbar**.

| Do this | What happens |
| --- | --- |
| Click the button | Jumps to the loudest sound source (music players first) |
| Click again within ~12 s | Jumps to the *next* source making sound, and so on |
| Nothing playing | Says so, or reopens the last (paused) media app |
| Source has no window | Names the program and shows **Mute it** / **Unmute it** |
| Right-click the window | **Save diagnostic report…** (what the app can see, for troubleshooting) |

### Optional: a keyboard shortcut, no window at all

1. Right-click `MusicFocus.exe` → *Show more options* → **Create shortcut**, and move the
   shortcut to your Desktop (shortcut keys only work for Desktop / Start-menu shortcuts).
2. Shortcut → **Properties** → in *Target*, add ` --go` after the path.
3. Click *Shortcut key* and press e.g. **Ctrl+Alt+M** → OK.

Now Ctrl+Alt+M jumps to whatever is playing, and pressing it again cycles.

## How it works

Three Windows features, combined:

1. **Audio sessions** (the Volume mixer's data): which processes are outputting sound
   *right now*, with live levels. This catches everything, including sounds with no media
   controls (ads, games, Web Audio, background scripts).
2. **Media sessions** (the media card in the volume/quick-settings flyout): which apps say
   they're playing, plus the song title. Used to rank music first and to identify the tab.
3. **UI Automation** (the accessibility API): reads browser tab strips to pick the exact
   tab. Chromium browsers (Chrome, Edge, Brave, Opera, Vivaldi) label playing tabs
   "Audio playing". Firefox tabs are matched by their sound indicator and the song title.
   The app never reads page content.

It then restores the window if minimized (or hidden in the tray), selects the tab and
brings the window to the front.

**Limits:** apps running *as administrator* can't be inspected by a normal app, so they're
brought forward but their tabs can't be read. Tab detection reads English labels; in
other languages it relies on the song title.

## Command line

```
MusicFocus.exe                  the one-button window
MusicFocus.exe --go             jump once and exit (for shortcuts/hotkeys)
MusicFocus.exe --go --quiet     ...without message boxes
MusicFocus.exe --go --log f.txt ...and write what happened to f.txt
MusicFocus.exe --report [f.txt] diagnostic report (opens in Notepad if no file given)
```

## Build

Needs the .NET 8 SDK on Windows, macOS or Linux (it cross-compiles):

```
dotnet build music-focus/MusicFocus.csproj -c Release
# → music-focus/bin/Release/net472/MusicFocus.exe  (single ~100 KB file)

dotnet run --project music-focus/tests/MatchingTests     # decision-logic tests (any OS)
pwsh music-focus/tests/e2e/run-e2e.ps1 -Exe <path-to-exe> # real end-to-end test (Windows)
```

`.github/workflows/music-focus.yml` builds the exe on Windows, runs both test suites with a
virtual sound card (Chrome, Edge and Firefox playing real audio, plus a window-less sound),
and uploads `MusicFocus.exe` as a downloadable artifact.
