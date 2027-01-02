# 0010 — Pi Web reaches a phone through EasyTier

## Status

Accepted. Implemented in `lib/phone-access` and Settings › Phone access.
Amended 2026-12-30: three of the four default nodes relay. Amended 2026-12-31:
the computer tells the Pi Web app its nodes and EasyTier's flags. Amended
2027-01-01: it moved from the desktop launchers into Pi Web, for every way to
install it; see "Pi Web's own, not the launchers'".

## Context

Reaching Pi Web at home from a phone took two things beginners do not have: a
private network between the two, and HTTPS, since a browser installs a web app
and runs its service worker only on a secure origin. `http://<address>` is not
one; `http://127.0.0.1` is, without a certificate.

## Decision

Pi Web runs EasyTier's `easytier-core` next to the server when the user
turns phone access on in Settings. The desktop apps bundle the program; elsewhere
Pi Web downloads it once the user agrees. The phone runs EasyTier too, inside
the Pi Web app for Android or as its official app, whose port forward puts Pi
Web at the phone's own `127.0.0.1`.

- **No network interface on either side** (`no_tun`): no administrator rights
  on the computer, no VPN slot on the phone, and Pi Web keeps listening on
  `127.0.0.1`.
- **Never without the password.** A request over the tunnel arrives from
  `127.0.0.1`, so the server cannot tell it from a local one. Phone access
  runs only while a password is set, and the password cannot be removed while it
  is on.
- **A scan signs in.** The Pi Web app has a code of its own in
  Settings: how to reach the computer, its name, and a login code. The app trades it
  through the tunnel for a session. It
  works once and for ten minutes, a few wrong ones void it, and the exported
  file has none: neither the password nor anything lasting is in a photo of the
  page beyond the network's key.
- **The Pi Web app checks which computer answers.** EasyTier lets any device
  with the network's key claim the computer's address, and a phone then talks
  to that device: it would get the session, or show a sign-in page of its own.
  So the app enters through a TLS port of the server (`gate.ts`), whose key its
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
  uses for 30 days, where phones still look for it.
- **Nothing on the phone is open** to other devices of the network: its
  whitelists allow no port.
- **No tunnel outlives its server.** Left behind it would lead phones to the
  next server on the port, which may ask for no password. So a small shell
  wrapper waits on a pipe from the server, which the kernel closes however the
  server ends, and ends `easytier-core` then; on Windows libuv's job does. The next
  server also ends what a lock file names as left over.
- **One server at a time.** Two with the same key would claim the same address in
  the network and take the gate's port from each other, after which phones have
  to scan again. A lock file next to the key names the one; the others say in
  Settings which port has it, and take over once it is gone.
- **The full `easytier-core`, not `easytier-mini`** (about 7 MB smaller): mini
  lacks UPnP and TCP hole punching.
- **Pi Web's own, not the launchers'.** Until 2027 the launchers held the switch,
  the password and a helper process, since `pi-web` had no such feature, and Linux
  and npm users went without. A launcher is now a graphical face of the `pi-web`
  command: **each of its menu items stands for a start option or a command that
  `pi-web` has** (the port, the hostname, `set-password`), a subset of them is
  enough, and a feature of Pi Web never goes into a launcher.
- **The password can be set while Pi Web runs**, in Settings or with `pi-web
  set-password`, next to `PI_WEB_PASSWORD`, which wins. It is kept as typed in
  `pi-web-password` in the agent folder, for its owner alone: sessions are signed
  with it, so a hash would have signed out every phone that was set up before. A
  password that is set is always asked for, whatever is switched on. This file and
  the switch are configuration that only Pi Web reads, a deliberate exception to
  CONTRIBUTING.md: the pi CLI has nothing they could mean.
- **Phones set up with the desktop apps stay set up.** At its first start
  a new app copies the key, the password and the switch of an older one to the
  agent folder (`packaging/move-old-settings.cjs`), where `pi-web` from npm shares
  them; the old files stay for going back. Signing phones in by the scan alone,
  without a password, was considered: every phone would have had to scan again,
  and iPhones would have needed another way to sign in.
- **The download is EasyTier's own release, checked against a digest in Pi Web.**
  On Windows the `Packet.dll` named below comes out of the same zip: there
  EasyTier passes it on, straight to the user, and Pi Web has no copy. `PI_WEB_EASYTIER` names a copy that someone fetched
  by hand, where GitHub is slow or blocked.
- **EasyTier's version is Pi Web's to choose.** Each Pi Web pins the one it was
  tried with, and an update of Pi Web brings another, never EasyTier's own newest.
  The user agreed to the download with the switch, so a later version comes
  without a question: whoever updates Pi Web from the phone is not at the
  computer to answer it. The old one carries the phones until then.
- **The default nodes introduce, and three of them relay.** Both sides connect to
  each, so one may be down. Every phone's configuration holds them, so they
  are names, behind which a server can move without a phone being set up again.
  Each is reached over TCP and UDP at once: a line can be bad for one alone.
  `a.xdde.de` only introduces. The others also carry what finds no direct
  way, encrypted with the network's secret, and only for networks named
  `pi-web-*` (`newKey()`). Such a node's own `--network-name` has to match its
  `--relay-network-whitelist` too: otherwise EasyTier 2.7.2 has everyone avoid
  it, and the traffic may go to `a.xdde.de`, which drops it.
- **Npcap's `Packet.dll` stays out of the desktop app.** `easytier-core.exe`
  links to it for a transport not used here, and its license does not let Pi Web
  pass it on, so `packaging/easytier/packet-stub` stands in.

## Consequences

- About 10 MB more per desktop zip; 26 to 43 MB to download elsewhere.
- Two devices behind strict NATs go through a node, which is slower. Settings
  shows which node, asked of `easytier-core`'s management port (`peers.ts`);
  the docs name the alternatives.
- In a container the two sides find a direct way less often.
- With a password set, the computer's own browser signs in too, once a month.
- The phone's part (EasyTier's screens, the paste) is EasyTier's and can change.
- On an iPhone EasyTier runs as the system's VPN, so it takes the VPN slot, and
  the configuration goes over as a file: the camera would offer to search the
  web for the code's text.
