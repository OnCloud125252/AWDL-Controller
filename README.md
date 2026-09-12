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
| Block AWDL For | Block for `30m`, `2h`, `1h30m`, or until `17:30`. |
| AWDL Menu Bar | Menu bar icon with the same actions. |
| Watched Apps | Pick apps that block AWDL while they run. |

## Uninstall

Run `Uninstall Helper` in the `AWDL Status` command.

## Build from source

```bash
make -C helper package    # builds helper/build/ and the release tarball
make -C helper stage      # puts the build where the extension expects it
cd raycast && bun install && bun run dev
```

## Credits

The kernel event loop follows [jamestut/awdlkiller](https://github.com/jamestut/awdlkiller).
