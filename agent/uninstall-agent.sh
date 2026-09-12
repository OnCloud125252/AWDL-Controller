#!/bin/sh
# Removes the per-user app watcher LaunchAgent. Runs as the normal user.
# The watched list is kept, so a later install restores the same choices.

set -eu

LABEL="com.oncloud.awdl-app-watcher"
SUPPORT_DIRECTORY="${HOME}/Library/Application Support/awdl-controller"
PLIST_TARGET="${HOME}/Library/LaunchAgents/${LABEL}.plist"

if [ "$(id -u)" -eq 0 ]; then
	echo "uninstall-agent.sh must NOT run as root." >&2
	exit 1
fi

launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true

rm -f "${PLIST_TARGET}"
rm -f "${SUPPORT_DIRECTORY}/awdl-app-watcher"
rm -f "${SUPPORT_DIRECTORY}/awdl-app-watcher.log"

echo "awdl-app-watcher removed"
