# Plan: AWDL Controller (Raycast extension + root helper)

## Context

AWDL (Apple Wireless Direct Link) is the `awdl0` network interface.
AirDrop, AirPlay, Handoff, and Universal Control use it.
When AWDL is active, Wi-Fi ping spikes happen.

`sudo ifconfig awdl0 down` does not hold.
On macOS Ventura and later, the system brings `awdl0` back up in less than one second.
This machine runs macOS 15.7.9 (Sequoia). `awdl0` is currently `UP,RUNNING`.

Goal: a Raycast extension that can block and allow AWDL.
A small root helper does the privileged work.
After a one-time install, the extension talks to the helper without a password prompt.

The repo is empty. Only `.agents/skills/` exists.
Rules from the skills: the extension lives in `raycast/`, use `bun` only, every action needs a toast or HUD and a shortcut.

## Decisions (agreed with the user)

| Topic | Decision |
| --- | --- |
| Helper language | C. Extend the `jamestut/awdlkiller` loop. |
| Install flow | "Install Helper" action inside Raycast. Downloads the helper from a GitHub Release, checks the SHA-256, then uses an admin password dialog. No binary ships inside the extension, so the Raycast Store can accept it. |
| Commands | `AWDL Status` (view), `Toggle AWDL` (no-view), `Block AWDL For` (no-view + argument), `AWDL Menu Bar` (menu-bar), `Watched Apps` (view, phase 2). |
| Auto-block per app | Phase 2. A user LaunchAgent watches app launch and quit events. Included in the steps. |
| State after reboot | Configurable: `remember`, `blocked`, `allowed`. The helper owns this setting. |
| Who can toggle | Socket mode `0660`, group `admin`. |
| Timed block | "Block for 30 min / 1 h / …". The helper uses one `poll()` timeout. Zero extra resource. |
| No deadline set | Nothing runs on a timer. The helper waits forever in `poll()`. The extension has no background refresh. |

## Prior art (reuse the idea, not the code)

| Project | Approach | Take from it |
| --- | --- | --- |
| `jamestut/awdlkiller` | ~100 line C daemon. Listens on an `AF_ROUTE` socket for `RTM_IFINFO`. When `awdl0` gets `IFF_UP`, it clears the flag with `ioctl(SIOCSIFFLAGS)`. Runs as a LaunchDaemon. | The event loop. It reacts before the system finishes the AWDL channel scan. No polling. |
| `oliverames/ping-warden` | Swift app + XPC helper, same `AF_ROUTE` idea. | Confirms the approach still works on current macOS. Too heavy for us (needs app bundle + code signing). |
| `raycast/extensions` `flush-dns/src/sudoSupport.ts` | `osascript -e 'on run argv … do shell script item 1 of argv with administrator privileges … end run' -- '<cmd>'`. | The admin password dialog. The command goes in `argv`, so no shell quoting problem. |
| `raycast/extensions` `speedtest` | Downloads the Ookla CLI at runtime into `environment.supportPath`, then runs it. Store accepted it. | The download-at-runtime pattern. The Store rejects binaries inside `assets/`, but accepts a checked download. |

## Architecture

```mermaid
flowchart LR
  subgraph EXT["Raycast extension: raycast/"]
    S["AWDL Status<br/>view"]
    T["Toggle AWDL<br/>no-view"]
    B["Block AWDL For<br/>no-view + arg"]
    M["AWDL Menu Bar<br/>menu-bar"]
    C["lib/helper-client.ts"]
    S --> C
    T --> C
    B --> C
    M --> C
  end
  C -- "unix socket 0660 root:admin<br/>/var/run/awdl-controller.sock" --> H["awdl-controller<br/>root LaunchDaemon"]
  H -- "AF_ROUTE events + ioctl" --> K[("kernel awdl0")]
  H -- "read/write" --> F["/var/db/awdl-controller/state"]
  S -- "1. download + SHA-256 check" --> G["GitHub Release<br/>awdl-controller-helper-v1.tar.gz"]
  G -- "extract" --> P["environment.supportPath/helper/"]
  S -- "2. Install / Update / Uninstall<br/>osascript admin dialog" --> P
  P -- "install.sh: copies + launchctl bootstrap" --> H
```

## Part 1: Helper (`helper/`)

### `helper/awdl-controller.c`

One process, one thread, `poll()` on two file descriptors.

| Item | Detail |
| --- | --- |
| Route socket | `socket(AF_ROUTE, SOCK_RAW, 0)`, non-blocking. Same as `awdlkiller`. |
| Control socket | `AF_UNIX` listener at `/var/run/awdl-controller.sock`. After `bind`: `chown root:admin`, `chmod 0660`. Unlink a stale socket file at start. |
| ioctl socket | `AF_INET` datagram socket for `SIOCGIFFLAGS` / `SIOCSIFFLAGS`. |
| Modes | `blocked`: keep `awdl0` down. `allowed`: do nothing. |
| Timed block | `until` = Unix epoch seconds, `0` = no deadline. Poll timeout = `-1` (wait forever) when `until == 0`. Poll timeout = `min(until - now, 60 s)` only while a deadline exists. On timeout, if `now >= until`, switch to `allowed` and go back to `-1`. The 60 s cap keeps the deadline correct after sleep and clock changes. No deadline means no wakeups at all. |
| Boot policy | `boot` = `remember` / `blocked` / `allowed`. Applied when the daemon starts. `remember` restores `mode` and `until` from the state file. If `until` already passed, the mode becomes `allowed`. |
| State file | `/var/db/awdl-controller/state`. Three lines: `mode=`, `until=`, `boot=`. Written with temp file + `rename` on each change. |
| Counters | `interventions` (times the daemon forced the interface down after a kernel event). In memory only. Reset on restart. |
| Interface index | Resolve `awdl0` with `if_nametoindex` at start. If it is `0` (Wi-Fi off), retry when the next route message arrives. The kernel sends a route message when the interface appears, so no timer is needed. Do not exit. |
| Switch to `blocked` | Clear `IFF_UP` now. Then react to `RTM_IFINFO` events. |
| Switch to `allowed` | Set `IFF_UP` now (macOS would do it on demand anyway). |
| Client read | `SO_RCVTIMEO` 1 s on the accepted socket. A stuck client cannot block the loop. Read one line, reply one line, close. |
| Signals | `SIGTERM` / `SIGINT`: unlink socket, exit 0. |
| Logging | `stderr` only. launchd redirects it to `/var/log/awdl-controller.log`. |
| Version | `#define HELPER_VERSION 1`. Returned in every reply. |

Drop the `setuid` code from `awdlkiller`. launchd already runs the daemon as root.

### Socket protocol

Request: one line. Reply: one JSON line, then the helper closes the connection.

| Request | Effect |
| --- | --- |
| `status` | No change. |
| `block` | `mode=blocked`, `until=0`. |
| `block <epochSeconds>` | `mode=blocked`, `until=<epochSeconds>`. |
| `allow` | `mode=allowed`, `until=0`. |
| `boot remember` / `boot blocked` / `boot allowed` | Set boot policy. |

Reply on success:

```json
{"ok":true,"version":1,"mode":"blocked","until":1757700000,"interfaceUp":false,"interventions":12,"boot":"remember"}
```

Reply on error: `{"ok":false,"error":"unknown command"}`.

The C side builds the JSON with `snprintf`. No JSON library needed.

### `helper/com.oncloud.awdl-controller.plist`

`Label`, `Program=/usr/local/bin/awdl-controller`, `RunAtLoad=true`, `KeepAlive=true`, `StandardErrorPath=/var/log/awdl-controller.log`.

### `helper/install.sh <sourceDir>` (runs as root)

1. `launchctl bootout system/com.oncloud.awdl-controller` (ignore failure).
2. `install -d -o root -g wheel -m 755 /usr/local/bin /var/db/awdl-controller`.
3. `install -o root -g wheel -m 755 "$sourceDir/awdl-controller" /usr/local/bin/awdl-controller`.
4. `install -o root -g wheel -m 644 "$sourceDir/com.oncloud.awdl-controller.plist" /Library/LaunchDaemons/`.
5. `launchctl bootstrap system /Library/LaunchDaemons/com.oncloud.awdl-controller.plist`.

Install and update are the same script.

### `helper/uninstall.sh` (runs as root)

`launchctl bootout`, then remove the plist, the binary, the socket, `/var/db/awdl-controller`, and the log.

### `helper/Makefile`

- `xcrun clang -O2 -Wall -Wextra -arch arm64 -arch x86_64` (Homebrew `clang` is first in `PATH` on this machine, so `xcrun` is required).
- `make` -> `helper/build/awdl-controller` (universal binary). `helper/build/` is gitignored.
- `make package` -> `helper/build/awdl-controller-helper-v<N>.tar.gz` with the binary, `install.sh`, `uninstall.sh`, the plist, and prints the SHA-256.
- `make stage` -> extracts the package into `environment.supportPath/helper/`. This is the dev shortcut. It fills the same folder the download step fills, so the extension has one install path only.

### Release (`.github/workflows/helper-release.yml`)

- Trigger: push of tag `helper-v<N>`.
- Runs on `macos-latest`: `make package`, then `gh release create` with the tarball and a `SHA256SUMS` file.
- After a release, update `HELPER_VERSION`, `HELPER_DOWNLOAD_URL`, and `HELPER_SHA256` in `raycast/src/lib/helper-release.ts`.

The extension pins one exact release per extension version. It never downloads "latest". This keeps the checksum meaningful.

## Part 2: Raycast extension (`raycast/`)

### Manifest (`raycast/package.json`)

| Command name | Title | Mode | Notes |
| --- | --- | --- | --- |
| `status` | AWDL Status | `view` | Detail + metadata + all actions. |
| `toggle` | Toggle AWDL | `no-view` | Flip mode. HUD. |
| `block-for` | Block AWDL For | `no-view` | Argument `duration` (text, required). Accepts `30m`, `2h`, `1h30m`, `17:30`. HUD. |
| `menu-bar` | AWDL Menu Bar | `menu-bar` | No `interval`. Icon shows state. Refreshes on click and after each extension action. |
| `watched-apps` | Watched Apps | `view` | Phase 2. Pick apps that auto-block AWDL while they run. |

The helper owns the boot policy. One source of truth. No preference stores state.

One extension-wide preference exists only to show the tradeoff warning in the Raycast settings screen:

```json
"preferences": [
  {
    "name": "acknowledgeTradeoffs",
    "type": "checkbox",
    "required": true,
    "title": "Tradeoffs",
    "label": "I understand that AirDrop, AirPlay, Handoff, Sidecar, and Universal Control stop while AWDL is blocked",
    "description": "AWDL is the radio link behind these features. Blocking it turns them off until you allow AWDL again.",
    "default": false
  }
]
```

- `required: true` makes Raycast open the settings screen on first run, before any command runs. The user reads the warning and checks the box once.
- The `description` field of the extension in `package.json` repeats the warning in one sentence. Raycast shows it in the settings header and in the Store.
- No code reads this preference. It is only a gate and a notice.

### `src/lib/helper-client.ts`

- `net.createConnection({ path: SOCKET_PATH })`, write `<command>\n`, collect until `end`, `JSON.parse`. 2 s timeout.
- Typed errors: `HelperNotInstalledError` (`ENOENT`), `HelperNotRunningError` (`ECONNREFUSED`), `HelperPermissionError` (`EACCES`), `HelperVersionMismatchError` (reply `version !== HELPER_VERSION`).
- Exports: `getStatus()`, `block(until?)`, `allow()`, `setBootPolicy(policy)`, `HELPER_VERSION`, types `HelperStatus`, `BootPolicy`.

### `src/lib/helper-release.ts`

- Three constants: `HELPER_VERSION`, `HELPER_DOWNLOAD_URL`, `HELPER_SHA256`. Nothing else.

### `src/lib/download.ts`

- `downloadHelper()`: `fetch(HELPER_DOWNLOAD_URL)` (Node 22 global fetch) -> `Buffer` -> `crypto.createHash("sha256")` -> compare with `HELPER_SHA256`. Mismatch throws `HelperChecksumError` and writes nothing.
- Writes the tarball to `environment.supportPath/helper.tar.gz`, then `execFile("/usr/bin/tar", ["-xzf", …, "-C", "<supportPath>/helper"])`.
- Result: `<supportPath>/helper/{awdl-controller, install.sh, uninstall.sh, com.oncloud.awdl-controller.plist}`.
- Node `fetch` does not add the quarantine attribute. launchd runs the binary as root without Gatekeeper checks. Ad-hoc signature comes from the Apple linker.

### `src/lib/install.ts`

- `installHelper()`: `downloadHelper()`, then the admin dialog.
- `uninstallHelper()`: admin dialog with `uninstall.sh` from the same folder. Needs a prior download. If the folder is missing, download first.
- Admin dialog: `/usr/bin/osascript -e '<on run argv … with administrator privileges … end run>' -- '/bin/sh <supportPath>/helper/install.sh <supportPath>/helper'` with `execFile`. Same pattern as `flush-dns`.
- One code path. Dev uses `make stage` to fill the same folder, then skips the download by calling the install action while the folder already holds the pinned version. The action checks the SHA-256 of the staged tarball too, so dev and prod run the same code.

### `src/lib/duration.ts`

- Pure functions only. No timers, no `setInterval`, no background work.
- `parseDuration("30m" | "2h" | "1h30m" | "17:30") -> epochSeconds`. Clock times roll to tomorrow when already passed.
- `formatUntil(epochSeconds) -> "15:30"`. Used once per render. No countdown.
- The helper enforces the deadline. The extension only reads `until` from the status reply and shows it.

### `src/lib/refresh.ts`

- `refreshMenuBar()`: `launchCommand({ name: "menu-bar", type: LaunchType.Background })` in `try/catch`. It throws when the menu bar command is disabled.

### `src/status.tsx` (Detail)

Data: `useCachedPromise(getStatus)`.

Metadata: Mode (tag, red = blocked, green = allowed), Interface (Up / Down), Blocked until, Interventions, After reboot, Helper version.

Actions (per `raycast-ux-feedback` policy, all with toast + shortcut):

| Action | Shortcut | Feedback |
| --- | --- | --- |
| Block AWDL / Allow AWDL (primary) | ⏎ | Animated -> Success toast |
| Block For… submenu: 30 min, 1 h, 2 h, 4 h, 8 h | ⌘B | Success toast "Blocked until 15:30" |
| After Reboot submenu: Remember / Blocked / Allowed | ⌘⇧B | Success toast |
| Refresh | ⌘R | revalidate |
| Install Helper / Update Helper | ⌘I | `confirmAlert`, Animated -> Success toast |
| Uninstall Helper | ⌃X, destructive style | `confirmAlert` destructive, Success toast |

When the helper is missing or old, the markdown explains why and the primary action becomes Install / Update Helper.

### `src/toggle.ts` (no-view)

`getStatus()` -> `allow()` or `block()` -> `showHUD("AWDL blocked")` / `showHUD("AWDL allowed")` -> `refreshMenuBar()`.
On error: `showHUD` with the error text (no toast in no-view).

### `src/block-for.ts` (no-view)

`parseDuration(argument)` -> `block(until)` -> `showHUD("AWDL blocked until 15:30")` -> `refreshMenuBar()`.

### `src/menu-bar.tsx`

- Icon: `Icon.WifiDisabled` (red tint) when blocked, `Icon.Wifi` when allowed, `Icon.Warning` when the helper is missing.
- Title: `until 15:30` when a deadline is set. Empty otherwise. No countdown, so no periodic refresh is needed.
- Items: status line (disabled), Block / Allow (⌘T), submenu Block For, submenu After Reboot, Open AWDL Status (⌘S, `launchCommand`), Refresh (⌘R).
- `isLoading` set to `false` after the socket call. Raycast then unloads the command. No process stays alive.
- No `interval` in the manifest. Raycast never launches this command in the background on its own.
- Refresh triggers: the user clicks the icon, or `refreshMenuBar()` runs after an action in `status`, `toggle`, or `block-for`.

> [!NOTE]
> Tradeoff: after a timed block expires, the icon still shows "blocked" until the next click or action. The helper already allowed AWDL at the deadline. Only the icon is late. This is the price for zero background work.

## Files to create

| Path | Purpose |
| --- | --- |
| `helper/awdl-controller.c` | Root daemon |
| `helper/com.oncloud.awdl-controller.plist` | LaunchDaemon plist |
| `helper/install.sh` | Install and update |
| `helper/uninstall.sh` | Remove all |
| `helper/Makefile` | Build helper and agent, package, stage |
| `agent/awdl-app-watcher.swift` | Phase 2. User LaunchAgent that watches app launches |
| `agent/com.oncloud.awdl-app-watcher.plist` | Phase 2. LaunchAgent plist |
| `agent/install-agent.sh`, `agent/uninstall-agent.sh` | Phase 2. Run as the user, no admin dialog |
| `.github/workflows/helper-release.yml` | Build and publish the tarball on tag push |
| `raycast/package.json` | Manifest, 5 commands, `bun` scripts |
| `raycast/tsconfig.json`, `raycast/.eslintrc.json` | From the skill template |
| `raycast/.gitignore` | `node_modules`, `dist`, `raycast-env.d.ts` |
| `raycast/assets/extension-icon.png` | 512x512 placeholder |
| `raycast/src/lib/helper-client.ts` | Socket client + types + errors |
| `raycast/src/lib/helper-release.ts` | Pinned version, URL, SHA-256 |
| `raycast/src/lib/download.ts` | Download, verify, extract into `supportPath` |
| `raycast/src/lib/install.ts` | Admin dialog install / uninstall |
| `raycast/src/lib/duration.ts` | Parse and format durations |
| `raycast/src/lib/refresh.ts` | Refresh menu bar |
| `raycast/src/status.tsx` | View command |
| `raycast/src/toggle.ts` | No-view command |
| `raycast/src/block-for.ts` | No-view command with argument |
| `raycast/src/menu-bar.tsx` | Menu bar command |
| `raycast/src/lib/watched-apps.ts` | Phase 2. Read and write `watched-apps.json` |
| `raycast/src/watched-apps.tsx` | Phase 2. View command to pick apps |
| `README.md` | What it does, install, uninstall, tradeoffs |
| `.gitignore` | Root ignores |

## Reuse

- Event loop (`AF_ROUTE`, `RTM_IFINFO`, `SIOCSIFFLAGS`): `jamestut/awdlkiller` `awdlkiller.c`.
- Admin dialog: `raycast/extensions` `extensions/flush-dns/src/sudoSupport.ts`.
- Raycast patterns: `.agents/skills/raycast-extension/SKILL.md` and `.agents/skills/raycast-extension/references/api/menu-bar-commands.md`.
- Toast and shortcut policy: `.agents/skills/raycast-ux-feedback/SKILL.md`.
- `ray` CLI: `.agents/skills/ray/SKILL.md`.
- `@raycast/utils`: `useCachedPromise`, `showFailureToast`.

## Steps

- [ ] 1. Root files: `.gitignore`, `README.md` skeleton.
- [ ] 2. `helper/awdl-controller.c`: port the `awdlkiller` loop, add control socket, modes, state file, timed block, boot policy.
- [ ] 3. `helper/Makefile`, plist, `install.sh`, `uninstall.sh`. Run `make -C helper package`. Confirm a universal binary and a tarball appear in `helper/build/`.
- [ ] 4. Manual helper test with `sudo ./helper/build/awdl-controller` in a terminal and `nc -U /var/run/awdl-controller.sock` (see Verification).
- [ ] 5. `raycast/` scaffold: `package.json`, `tsconfig.json`, `.eslintrc.json`, icon. `bun install`. Set `author` to the handle from `bunx ray profile`.
- [ ] 6. `src/lib/helper-client.ts`, `duration.ts`, `refresh.ts`, `helper-release.ts`, `download.ts`, `install.ts`.
- [ ] 7. `src/status.tsx` with install and uninstall actions. `make -C helper stage`, then test the install flow from Raycast.
- [ ] 7b. `.github/workflows/helper-release.yml`. Push tag `helper-v1`. Put the release URL and SHA-256 into `helper-release.ts`. Test the real download path.
- [ ] 8. `src/toggle.ts`, `src/block-for.ts`.
- [ ] 9. `src/menu-bar.tsx`.
- [ ] 10. `bun run lint` and `bun run build` clean. Phase 1 done. Run all phase 1 verification before step 11.
- [ ] 11. Phase 2: `agent/awdl-app-watcher.swift`, plist, `install-agent.sh`, `uninstall-agent.sh`. Add `swiftc` build and the agent files to `make package`.
- [ ] 12. Phase 2: manual agent test from a terminal (see Verification, Agent alone).
- [ ] 13. Phase 2: `src/lib/watched-apps.ts`, `src/watched-apps.tsx`. Extend `install.ts` and `status.tsx` so Install and Uninstall also handle the agent. Add a "Watched Apps" item to the menu bar.
- [ ] 14. Phase 2: new tag `helper-v2`, update `helper-release.ts`. `bun run lint` and `bun run build` clean. Update `README.md`.

## Verification

### Helper alone

1. `make -C helper package` builds without warnings. `lipo -info helper/build/awdl-controller` shows `arm64 x86_64`. `shasum -a 256 helper/build/*.tar.gz` matches the printed value.
2. `sudo helper/build/awdl-controller` in a terminal. `ls -l /var/run/awdl-controller.sock` shows `srw-rw---- root admin`.
3. `printf 'block\n' | nc -U /var/run/awdl-controller.sock` replies `mode":"blocked"`. `ifconfig awdl0` shows no `UP`.
4. Open AirDrop in Finder. `ifconfig awdl0` still shows no `UP` after 10 s. `status` shows `interventions` > 0.
5. `printf 'block %s\n' "$(( $(date +%s) + 90 ))" | nc -U …`. After 90 s, `status` shows `allowed` and `ifconfig awdl0` shows `UP`.
6. `printf 'boot blocked\n' | nc -U …`, kill the daemon, start again. `status` shows `blocked`.
7. Kill with `SIGTERM`. The socket file is gone.
8. Turn Wi-Fi off, start the daemon. It does not exit. Turn Wi-Fi on. `block` works.

### Extension

1. `cd raycast && bun run dev`. All commands show in Raycast.
1b. First run of any command opens the Raycast settings screen with the tradeoff warning. The command does not run until the box is checked. After the check, the screen does not come back.
2. `AWDL Status` with no helper: shows install text. `Install Helper` shows an Animated toast "Downloading helper…", then asks for the admin password. After it, status shows `allowed`. `ls ~/Library/Application\ Support/com.raycast.macos/extensions/awdl-controller/helper/` shows the four files.
2b. Edit `HELPER_SHA256` to a wrong value. `Install Helper` fails with a checksum toast and installs nothing. Restore the value.
3. `Toggle AWDL`: HUD shows `AWDL blocked`. `ifconfig awdl0` has no `UP`. Menu bar icon changes within a few seconds.
4. `Block AWDL For 2m`: HUD shows the time. Menu bar title shows `until HH:MM`. After 2 min, `ifconfig awdl0` shows `UP`. Click the menu bar icon. It shows `allowed`.
4b. Resource check: with no deadline, `sudo fs_usage -w -f syscall awdl-controller` shows no wakeups for 60 s. `ps -o %cpu -p $(pgrep awdl-controller)` shows `0.0`. No `node` process from the extension runs in `ps` while Raycast is idle.
5. `After Reboot -> Blocked`, then `sudo launchctl kickstart -k system/com.oncloud.awdl-controller`. Status shows `blocked`.
6. Bump `HELPER_VERSION` in the C file only. Status shows `Update Helper`. Run it. Version matches again.
7. `Uninstall Helper`: asks to confirm. After it, status shows install text again. `ls /Library/LaunchDaemons | grep awdl` is empty.
8. `bun run lint` prints four `ready` lines. `bun run build` exits 0.

### Agent alone (phase 2)

1. `make -C helper package` also builds `helper/build/awdl-app-watcher`. `lipo -info` shows `arm64 x86_64`.
2. Write `["com.apple.TextEdit"]` to `~/Library/Application Support/awdl-controller/watched-apps.json`. Start `helper/build/awdl-app-watcher` in a terminal (not as root).
3. Open TextEdit. `printf 'status\n' | nc -U /var/run/awdl-controller.sock` shows `blocked`. Quit TextEdit. `status` shows `allowed`.
4. Run `block` by hand, open TextEdit, quit TextEdit. `status` still shows `blocked`. The agent restored the previous mode.
5. Edit the JSON while the agent runs. Open the new app. It blocks. No restart was needed.
6. `ps -o %cpu -p $(pgrep awdl-app-watcher)` shows `0.0` while idle.

### Extension (phase 2)

1. `Install Helper` now also creates `~/Library/LaunchAgents/com.oncloud.awdl-app-watcher.plist`. `launchctl print gui/$UID/com.oncloud.awdl-app-watcher` shows `state = running`.
2. `Watched Apps` command lists installed apps. Add TextEdit with the toggle action. A Success toast shows "1 app watched". The JSON file holds the bundle ID.
3. Open TextEdit. Menu bar icon shows blocked after a click. Quit TextEdit. It shows allowed.
4. Remove TextEdit from the list. Open TextEdit. Nothing changes.
5. `Uninstall Helper` removes the agent too. `launchctl print gui/$UID/com.oncloud.awdl-app-watcher` fails with "could not find service".

## Phase 2: auto-block when a chosen app runs

Scheduled as steps 11 to 14. Start it only after phase 1 passes all its verification.

### Why none of the current parts can do it

| Part | Can it see app launches? |
| --- | --- |
| Raycast commands | No. Commands are short-lived. The only way is `interval` polling, which we rejected. |
| Root helper | No clean way. `NSWorkspace` needs a user session. `kqueue` `EVFILT_PROC` only tracks known pids. Endpoint Security needs an Apple entitlement. |
| New per-user LaunchAgent | Yes. `NSWorkspace.shared.notificationCenter` sends `didLaunchApplicationNotification` and `didTerminateApplicationNotification`. Event driven. Zero polling. |

So the feature needs one more small process: a user LaunchAgent.

```mermaid
flowchart LR
  W["Watched Apps<br/>Raycast view"] -- "writes JSON" --> J["~/Library/Application Support/awdl-controller/watched-apps.json"]
  A["awdl-app-watcher<br/>user LaunchAgent, Swift"] -- "kqueue vnode watch" --> J
  N["NSWorkspace launch / quit events"] --> A
  A -- "block / allow on the same socket" --> H["awdl-controller helper"]
```

### Design

- `agent/awdl-app-watcher.swift` (~150 lines). Foundation + AppKit. Built with `swiftc` from the same `Makefile`.
- On start: read `watched-apps.json` (list of bundle IDs). Check `NSWorkspace.shared.runningApplications` for apps that already run.
- On launch of a watched app: if this is the first watched app running, ask the helper for `status`, store `previousMode`, send `block`.
- On quit of the last watched app: send `block`, `block <until>`, or `allow` to restore `previousMode`.
- On change of `watched-apps.json` (kqueue vnode event): reload the list. No timer.
- Idle cost: one process in a run loop, about 10 MB memory, 0.0 percent CPU. It wakes only on app launch, app quit, or file change.
- Ships in the same release tarball as the helper. One download, one checksum.
- Install: `install-agent.sh` copies the binary to `~/Library/Application Support/awdl-controller/awdl-app-watcher` and the plist to `~/Library/LaunchAgents/com.oncloud.awdl-app-watcher.plist`, then `launchctl bootstrap gui/$UID`. It runs as the user with plain `execFile`. No admin dialog. The root `install.sh` must not do this part, because LaunchAgents belong to the user session.
- The "Install Helper" action runs both scripts in order: root `install.sh` (admin dialog), then user `install-agent.sh`. "Uninstall Helper" runs both uninstall scripts.
- Socket access: the agent runs as the user, who is in the `admin` group. Same `0660` rule as the extension.
- New Raycast command `watched-apps` (view): `List` of installed apps from `getApplications()`. Section "Watched" on top, section "All Apps" below. Primary action toggles watch state (⏎). Success toast with the count, for example "2 apps watched". Remove uses `Action.Style.Destructive` with ⌃X. Refresh ⌘R.
- `lib/watched-apps.ts`: `readWatchedApps()`, `writeWatchedApps(bundleIds)`. Atomic write with temp file + rename, so the agent never reads a half file.
- Menu bar gets one more item: "Watched Apps…" (⌘W) that opens the view with `launchCommand`.
- The helper does not change. The agent is one more client of the same socket.

### Cost estimate

| Item | Size |
| --- | --- |
| Swift agent + plist | ~150 lines + 1 file |
| Makefile and install script changes | ~20 lines |
| `watched-apps.tsx` + `lib/watched-apps.ts` | ~200 lines |
| Verification steps | 5 more |

About 40 percent on top of phase 1. Medium complexity. No new risk to phase 1, because the agent only sends the same socket commands.

Order: phase 1 first, verified end to end, then phase 2 on top. This follows the "grow in layers" rule in `AGENTS.md`.

> [!NOTE]
> The Raycast Store does not accept native binaries inside `assets/`. It does accept extensions that download a tool at runtime with a checksum (example: `speedtest`). So `bun run publish` stays possible. Store review may still ask questions about a root daemon. That is a review risk, not a technical block.

> [!WARNING]
> While AWDL is blocked, AirDrop, AirPlay, Handoff, Sidecar, and Universal Control do not work. This warning appears in three places: the required `acknowledgeTradeoffs` preference in the Raycast settings screen, the extension `description` in `package.json`, and the `README.md`.
