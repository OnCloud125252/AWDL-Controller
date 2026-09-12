# AWDL Controller

Block and allow AWDL (`awdl0`) from Raycast.

AWDL is the radio link behind AirDrop, AirPlay, Handoff, Sidecar, and Universal Control.
When AWDL is active, the Wi-Fi card leaves its channel to scan. This causes ping spikes.

`sudo ifconfig awdl0 down` does not hold. macOS brings the interface back up in less than one second.
This project runs a small root daemon that puts the interface back down the moment the kernel raises it.

> [!WARNING]
> While AWDL is blocked, AirDrop, AirPlay, Handoff, Sidecar, and Universal Control do not work.
> Allow AWDL again to get them back.

## Parts

| Part | What it does |
| --- | --- |
| `helper/` | Root LaunchDaemon in C. Listens for kernel interface events. Owns the mode. |
| `agent/` | User LaunchAgent in Swift. Blocks AWDL while a chosen app runs. |
| `raycast/` | The Raycast extension. Talks to the helper over a Unix socket. |

## Install

1. Open the `AWDL Status` command in Raycast.
2. Run `Install Helper`. It downloads the helper, checks the SHA-256, and asks for your admin password once.
3. Done. No password is needed after this.

## Commands

| Command | What it does |
| --- | --- |
| AWDL Status | Show state. Block, allow, block for a set time, set the boot policy. |
| Toggle AWDL | Flip between blocked and allowed. |
| Block AWDL for | Block for `30m`, `2h`, `1h30m`, or until `17:30`. |
| AWDL Menu Bar | Menu bar icon with the same actions. |
| Watched Apps | Pick apps that block AWDL while they run. |

## After a reboot

The helper owns this setting. Choose it in **AWDL Status** under **After Reboot**.

| Setting | What happens |
| --- | --- |
| Remember the last state | The helper restores the mode it had. A timed block that already ended becomes allowed. |
| Always blocked | AWDL is blocked from boot. |
| Always allowed | AWDL is allowed from boot. |

## Watched apps

Add an app in **Watched Apps**. The agent blocks AWDL while that app runs.
When the app quits, the agent restores what you had before, so your own block is never undone.

> [!NOTE]
> This works for normal apps, which is what games and call apps are.
> macOS does not report launches for menu bar only apps, so those cannot be watched.

## Resource use

Nothing polls.

- The helper waits in `poll()` with no timeout unless a timed block is set.
- The agent wakes only on an app launch, an app quit, or a change to the watched list.
- The menu bar command has no refresh interval. It redraws when you click it or after an action.

A timed block is the only timer, and the helper owns it.

## Uninstall

Run `Uninstall Helper` in the `AWDL Status` command.

## Build from source

```bash
make -C helper package    # builds helper/build/ and the release tarball
make -C helper pin        # prints the constants for src/lib/helper-release.ts
cd raycast && bun install && bun run dev
```

The extension installs from the exact archive named in `raycast/src/lib/helper-release.ts`,
and checks its SHA-256 first. That constant may be an https URL or a local path,
so a development build and a release install run the same code.

## Tests

```bash
sudo helper/verify-all.sh   # daemon behavior, then a real launchd install
agent/test-agent.sh         # app watcher, against a mock helper, no root
```

## Credits

The kernel event loop follows [jamestut/awdlkiller](https://github.com/jamestut/awdlkiller).
