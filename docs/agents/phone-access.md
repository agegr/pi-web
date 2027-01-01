# Phone access and the stored password

Files: `lib/phone-access/**`, `app/api/phone-access/**`, `components/PhoneConfig.tsx`, `lib/web-password.ts`, `app/api/web-auth/password/**`, `bin/web-password.js`, `bin/set-password.js`, `lib/bind-address.ts`.

The design and its reasons are in [ADR 0010](../adr/0010-phone-access.md). Throttling and the session cookie are in [files-and-access.md](files-and-access.md), Web password throttling.

## The password
- `currentWebPassword()` (`lib/web-password.ts`) is the one reader: a non-empty `PI_WEB_PASSWORD`, else `<agentDir>/pi-web-password`. `proxy.ts` asks it per request, so it must not import the pi SDK; `lib/web-auth.ts` stays pure and takes the password as an argument. The file is looked at with one `stat` each time and read when it is another one, which is how `pi-web set-password` reaches a running server.
- A file that exists and cannot be read throws, so the request fails; it never counts as no password. While phone access runs (`holdWebPassword()`) or Pi Web listens beyond loopback, a file deleted or emptied by hand leaves the last password in force until the server ends.
- Plain text on purpose: sessions are HMACs keyed by the password, and the desktop apps hand over the one that paired phones are signed in with. Another storage form or key signs out every phone.
- An open event stream is never asked for the password again, nor is an HTML preview's token, so a change ends all of them (`onWebPasswordChange()` in `instrumentation-node.ts`). The streams a second later: the browser that made the change must have its new cookie before its streams reconnect, or it lands on `/login`.
- `DELETE /api/web-auth/password` refuses while the phone switch is on (running or not) and while Pi Web listens beyond loopback. The present password is not asked for again: whoever is signed in can run commands, `set-password` included.

## Phone access
- One `PhoneAccess` per process, on `globalThis` (`getPhoneAccess()`), since the routes and the instrumentation each have their own copy of the module. Every change goes through its queue.
- **What paired phones hold** must not change without a new scan: `id`, `networkName`, `networkSecret`, `gatePort`, `gateKey` in the key file, `COMPUTER_ADDRESS`, Pi Web's port for the EasyTier app, and the gate's protocol (`gate.ts`, `login.ts`, `phoneCode()`), which pi-web-android's `Pairing` and `Tunnel` read. Nodes, the name and EasyTier's flags follow by themselves (`phoneSettings()`).
- The switch is `enabled` in the key file. `resume()` takes it up at a production start; `next dev` does not, or a checkout would take phone access from the Pi Web in use. A server that has seen the switch on (at its start, or asked for the status) looks every 5 s for what keeps it from running (another owner, no password, no program) and for a switch turned off by another server.
- `<key file>.lock` names the server that has it, and the pid of its `easytier-core`. A lock counts while its pid is a running Next.js server; in a container the next server often gets the same pid, so an own pid without an own lock is a leftover. On Windows, where `pi-web stop` leaves the lock and any Node.js program passes for a server, one with this server's own port is a leftover too.
- `WATCHED` in `runtime.ts` is the shell wrapper that ends `easytier-core` with the server. Test a change to it with `kill -9` on `next-server`, on Linux too (`dash` and BusyBox `ash`).
- The status is polled while its section is on screen; the codes are a request of their own (`codeId` says when), since they hold the key.
- EasyTier's version is pinned twice, in `packaging/easytier/release` for the desktop builds and in `lib/phone-access/easytier.ts`; a test holds them together. A new version may link to other DLLs on Windows: compare the imports of `easytier-core.exe` with `FILES` there and with `packet-stub`.
- `packaging/phone-access/e2e.mjs` opens a running Pi Web as a phone does, over the real EasyTier. Run it against a scratch agent dir: it replaces the network's nodes.
