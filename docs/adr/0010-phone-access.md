# 0010 — The desktop apps reach a phone through a bundled EasyTier

## Status

Accepted. Implemented in `packaging/phone-access` and both launchers.
Amended 2026-12-30: three of the four default nodes relay. Amended 2026-12-31:
the computer tells the Pi Web app its nodes and EasyTier's flags.

## Context

Reaching Pi Web at home from a phone took two things beginners do not have: a
private network between the two, and HTTPS, since a browser installs a web app
and runs its service worker only on a secure origin. `http://<address>` is not
one; `http://127.0.0.1` is, without a certificate.

## Decision

The desktop apps bundle EasyTier's `easytier-core` and run it, when the user
turns phone access on, next to the server. The phone runs EasyTier too, inside
the Pi Web app for Android or as its official app, whose port forward puts Pi
Web at the phone's own `127.0.0.1`.

- **No network interface on either side** (`no_tun`): no administrator rights
  on the computer, no VPN slot on the phone, and Pi Web keeps listening on
  `127.0.0.1`.
- **Never without the password.** A request over the tunnel arrives from
  `127.0.0.1`, so the server cannot tell it from a local one. The launchers
  start phone access only next to a server that asks for the password.
- **A scan signs in.** The Pi Web app has a code of its own on the setup
  page: how to reach the computer, its name, and a login code. The app trades it
  through the tunnel for a session, which the helper gets with the password. It
  works once and for ten minutes, a few wrong ones void it, and the exported
  file has none: neither the password nor anything lasting is in a photo of the
  page beyond the network's key.
- **The Pi Web app checks which computer answers.** EasyTier lets any device
  with the network's key claim the computer's address, and a phone then talks
  to that device: it would get the session, or show a sign-in page of its own.
  So the app enters through a TLS port of the helper (`gate.mjs`), whose key its
  code names, and talks to nobody else. The EasyTier app cannot check this, so
  there **the network's key is worth as much as the password**.
- **Only Pi Web's port and the gate's** pass (`tcp_whitelist`); strangers
  get neither in nor through (`private_mode`, an empty relay list); the
  management port stays on `127.0.0.1`, where EasyTier's default is every
  interface.
- **The computer keeps the Pi Web app up to date**, so that a change needs no
  scan and seldom a new app. After it has connected, and when it sees another
  `easytier-core` on the computer, the app asks the gate for the computer's name,
  the nodes and EasyTier's flags (`phoneSettings()`), keeps them if they are new, and
  uses them from its next connection on. It takes no flag that would open a network
  interface or turn encryption off, and does without the flags if its EasyTier
  does not know one. The network's key is not among them: every user of the
  computer reaches the gate's port. The computer stays at nodes it no longer
  uses for 30 days, where phones still look for it, whether the user changed them
  or a new version's default ones are others.
- **Nothing on the phone is open** to other devices of the network: its
  whitelists allow no port.
- **No tunnel outlives its server.** The helper ends `easytier-core` however it
  ends; on macOS, where a killed helper cannot, the launcher finds it by path
  before it starts a server, which may ask for no password, and on Windows the
  job object ends it.
- **The full `easytier-core`, not `easytier-mini`** (about 7 MB smaller): mini
  lacks UPnP and TCP hole punching.
- **One implementation for both apps**: Node scripts that keep the key, run
  `easytier-core` and serve the setup page. The launchers hold the switch, the
  password and the process. A page, not a native window, because the apps have
  none and the page is one to write and test.
- **The default nodes introduce, and three of them relay.** Both sides connect to
  each, so one may be down. Every phone's configuration holds them, so they
  are names, behind which a server can move without a phone being set up again.
  Each is reached over TCP and UDP at once: a line can be bad for one alone.
  `a.xdde.de` only introduces. The others also carry what finds no direct
  way, encrypted with the network's secret, and only for networks named
  `pi-web-*` (`newKey()`). Such a node's own `--network-name` has to match its
  `--relay-network-whitelist` too: otherwise EasyTier 2.7.2 has everyone avoid
  it, and the traffic may go to `a.xdde.de`, which drops it.
- **Npcap's `Packet.dll` stays out.** `easytier-core.exe` links to it for a
  transport not used here, and its license does not let Pi Web pass it on, so
  `packaging/easytier/packet-stub` stands in.

## Consequences

- About 10 MB more per zip.
- Two devices behind strict NATs go through a node, which is slower. The page
  shows which node, asked of `easytier-core`'s management port (`peers.mjs`);
  the docs name the alternatives.
- The npm package and the Docker image do not have it: there, a VPN or a
  reverse proxy stays the answer.
- The phone's part (EasyTier's screens, the paste) is EasyTier's and can change.
- On an iPhone EasyTier runs as the system's VPN, so it takes the VPN slot, and
  the configuration goes over as a file: the camera would offer to search the
  web for the code's text.
