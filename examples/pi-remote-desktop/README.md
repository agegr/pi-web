# pi-remote-desktop

`/desktop` opens this computer's screen in a Pi Web tab. See, hear and control a Mac or a Windows
x64 PC from another computer or a phone. This prototype needs a Pi Web with a binary channel for web
cards (`onConnect`, [docs/integrations.md](../../docs/integrations.md)), as in this checkout.

**Anyone who can log into this Pi Web can see and control the desktop.** Set a password before
making it reachable by others. Windows shows no indicator that someone is watching.

## Try it

Use Node 22.19 or later and Git. Run `npm ci` in the repository root first. Stop any dev or
production server in this checkout before rebuilding Pi Web. Sign in at the computer's desktop.

- **macOS** needs the Xcode command line tools. The build compiles both programs locally.
  Allow **Screen & System Audio Recording** and **Accessibility** for the app that starts Pi Web.
- **Windows x64** needs Visual Studio 2022 Build Tools with Desktop development with C++, a Windows
  SDK and CMake 3.28 or later (the Visual Studio C++ CMake tools work). The build downloads the
  upstream Windows driver, checks its SHA-256 against `driver.json` at the revision in
  [driver-commit](driver-commit), and checks its DLL requirements and protocol before installing it.
  It also builds the audio helper and checks its packet format and silence handling with synthetic
  samples. To compile the driver too, install rustup and use
  `npm run driver -- <path-to-upstream-checkout>` at that same revision instead of `npm run driver`.

In this folder, run the following commands, then send `/desktop` in the page that opens.

```sh
npm install
npm run bundle
npm run driver
node try.mjs
```

The trial uses a separate data folder and listens on `127.0.0.1:30142`. Ctrl+C ends it.
To listen on another address, set `PI_REMOTE_DESKTOP_HOST` and, with it, `PI_WEB_PASSWORD`: the trial
does not start there without one. `PI_REMOTE_DESKTOP_ADVERTISE` is the address it prints and opens.
To use this extension with your own Pi Web of this checkout, run `pi install <this folder>`.
For development, `PI_REMOTE_DESKTOP_DRIVER` and `PI_REMOTE_DESKTOP_SOUND` override the programs
in `bin/` with absolute paths.

## On a phone

For the Pi Web app on Android, run `node try.mjs --phone`. It generates a password and opens the
pairing page. On Windows, set the path to the EasyTier executable from the extracted Pi Web first.

```powershell
$env:PI_WEB_PHONE_CORE = "C:\path\to\Pi Web\payload\easytier\easytier-core.exe"
node try.mjs --phone
```

| | |
| --- | --- |
| One finger | moves the pointer, as on a trackpad |
| Tap, two-finger tap | click, right click |
| Double tap | double click |
| Rest a finger, then move | drag |
| Two fingers | scroll; pinch to zoom the picture |

The first touch or click takes the control and turns the sound on. Leaving the card gives the control
back. The speaker button turns the sound off and on.

## Limits

- A locked screen and Windows UAC prompts cannot be viewed or dismissed remotely. Unlock or
  answer locally to resume. Apps running as administrator remain visible but cannot be controlled.
- Rotated displays are unsupported on Windows. On a Mac keyboard, Command acts as Ctrl when
  controlling Windows. Use the phone's Win key for Windows shortcuts.
- One page at a time has the screen: the one opened last.
- The page must be `https` or `127.0.0.1`: browsers decode video (WebCodecs) only there.
- Audio may lag behind the picture, especially over a slow network. The host keeps playing it too.
  The browser needs `AudioDecoder` (Safari 26 or later). Windows captures the default output device.
- Pasting types the text. File transfer and clipboard sharing are unavailable.

## Tests

These tests leave the real desktop and audio devices alone. `test/fake-driver.mjs` speaks
the driver's protocol, shows a recorded picture and writes down what it is asked, and
`test/fake-sound.mjs` plays two tones.

```bash
npm test                          # the extension's side
npm run test:browser              # the card in Chrome, as a phone and as a computer
npm run test:browser -- phone     # one of them: phone, computer
```

They need the checkout's own `npm install`. The browser test also needs Google Chrome on macOS or Windows. It
builds Pi Web when its code is newer than the build, starts a server on a free port with a temporary
data folder, and goes through the gestures, the keyboard, a connection that is cut and comes back, two
pages that want the screen, Mac permissions, Windows shortcuts and refused control. When a step
fails, it names the folder with pictures of the pages and the driver and server logs.
`HEADED=1` shows the browser.

Use `try.mjs` to check the real driver and sound, decoding on a phone, and responsiveness over
a slow network.

## How it works

`extension.ts` claims a web card with `onConnect`, which gives it a binary channel to the card.
`desktop.ts` passes the card's messages to the driver (`driver.ts`), a program that records the screen
and moves the mouse, and the driver's pictures back. `web/` is the card, bundled into `dist/`.

A separate helper runs only while the viewer listens. `mac/sound.swift` and `windows/sound.cpp`
send 20 ms of stereo Opus at 48 kHz and 96 kbit/s per packet, pausing during silence. The Windows
helper uses WASAPI loopback and links [libopus](https://github.com/xiph/opus) statically
(BSD-3-Clause, license copied to `bin/opus-LICENSE`). The card decodes the packets and plays them
from a short queue (`web/speaker.ts`), which grows when the network is late.

The driver is the one of [pi-roam-computer-use](https://github.com/badlogic/pi-roam-computer-use) by
Mario Zechner (MIT, see `LICENSE`), pinned to the same commit on both systems. The protocol, the
player, the touch gestures and the input records are adapted from it, and `test/screen.fixture` is its
recording.
