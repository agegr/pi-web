# pi-remote-desktop

`/desktop` shows this Mac's screen in a Pi Web tab, to see, hear and control it from another computer
or a phone. A prototype: Mac only, and it needs a Pi Web whose web cards have a binary channel
(`onConnect`, [docs/integrations.md](../../docs/integrations.md)), as this checkout's do.

## Try it

In Terminal, in this folder:

```bash
npm install && npm run bundle && npm run driver
node try.mjs            # on this Mac
node try.mjs --phone    # and on a phone, with the Pi Web app for Android
```

Then send `/desktop`. macOS wants two permissions, **Screen & System Audio Recording** and
**Accessibility**, for the app Pi Web was started from (the card names it).

To use it with your own Pi Web of this checkout: `pi install <this folder>`.

## On a phone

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

- Whoever can open this Pi Web can open the screen: set a password before others can reach it.
- A locked screen shows nothing and cannot be unlocked from here.
- One page at a time has the screen: the one opened last.
- The page must be `https` or `127.0.0.1`: browsers decode video (WebCodecs) only there.
- The sound comes a little after the picture, and later over a slow network. The Mac goes on playing it
  too: turn its volume down there. A browser without `AudioDecoder` (Safari before 26) gives none.
- No files, no clipboard sharing; pasting types the text.

## Tests

Neither records or operates this Mac, and neither needs a permission: `test/fake-driver.mjs` speaks
the driver's protocol, shows a recorded picture and writes down what it is asked, and
`test/fake-sound.mjs` plays two tones.

```bash
npm test                          # the extension's side
npm run test:browser              # the card in Chrome, as a phone and as a computer
npm run test:browser -- phone     # one of them: phone, computer
```

They need the checkout's own `npm install`. The browser test also needs a Mac with Google Chrome. It
builds Pi Web when its code is newer than the build, starts a server on a free port with a temporary
data folder, and goes through the gestures, the keyboard, a connection that is cut and comes back, two
pages that want the screen, and a missing permission. When a step fails, it names the folder with
pictures of the pages, the driver's log and the server's. `HEADED=1` shows the browser.

What they cannot tell: the real driver and the real sound, decoding on a phone, and how it feels over
a slow network. Use `try.mjs` for those.

## How it works

`extension.ts` claims a web card with `onConnect`, which gives it a binary channel to the card.
`desktop.ts` passes the card's messages to the driver (`driver.ts`), a program that records the screen
and moves the mouse, and the driver's pictures back. `web/` is the card, bundled into `dist/`.

The driver gives no sound. `mac/sound.swift` records it, a program of its own that runs only while the
card has its sound on: Opus at 96 kbit/s, and nothing while the Mac is quiet. The card decodes it and
plays it from a short queue (`web/speaker.ts`), which grows when the network is late.

The driver is the one of [pi-roam-computer-use](https://github.com/badlogic/pi-roam-computer-use) by
Mario Zechner (MIT, see `LICENSE`), built here from its source at a fixed commit. The protocol, the
player, the touch gestures and the input records are adapted from it, and `test/screen.fixture` is its
recording.
