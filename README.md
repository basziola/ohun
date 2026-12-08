# Ohùn

**A house for every sound you own.** Free sound library for editors and motion designers.

Drop in your sound folders. Ohùn searches all of them at once, lets you compare sounds side by side, and drag
just the part you need straight into Premiere, After Effects, Resolve or any app.

- **Website:** https://basziola.github.io/ohun/
- **Download:** [Mac](https://github.com/basziola/ohun/releases/latest/download/Ohun-Mac.dmg) ·
  [Windows](https://github.com/basziola/ohun/releases/latest/download/Ohun-Windows-Setup.exe) ·
  [Use in your browser](https://basziola.github.io/ohun/app/)

No account, no upload: your sounds never leave your computer. Ohùn doesn't host sounds.

*Ohùn* means "sound" and "voice" in Yorùbá.

Designed by [Ilemotion](https://www.instagram.com/ilemotion/) (Abdulbasit Abdulraheem), built with the help of Claude.

## First open
- **Mac:** right-click Ohùn → Open (the app isn't signed by Apple yet).
- **Windows:** if SmartScreen warns you, click More info → Run anyway.

## What's inside
| Folder | What |
| --- | --- |
| `web/` | The app's screen (HTML/CSS/JS). Also runs on its own in a browser. |
| `mac/` | Mac app (Swift + the system's WebKit). `Make Ohun Installer.command` builds `Ohun-Mac.dmg`. |
| `win/` | Windows app (Electron). `Make Windows Installer.command` builds `Ohun-Windows-Setup.exe` (needs `brew install makensis`). |
| `site/` | The website (GitHub Pages). `site/app/` is a copy of `web/`; refresh it with `Update Website.command`. |

Fonts: Nunito (SIL Open Font License, see `web/fonts/OFL.txt`).

## Licence
The code is MIT licensed (see `LICENSE`). The Ohùn name and logo belong to Ilemotion and aren't covered by the licence.
