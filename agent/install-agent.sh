#!/bin/sh
# Installs the per-user app watcher LaunchAgent. Runs as the normal user, not
# as root: a LaunchAgent belongs to the GUI session, and NSWorkspace needs it.
#
# Usage: install-agent.sh <sourceDirectory>

set -eu

SOURCE_DIRECTORY="${1:?usage: install-agent.sh <sourceDirectory>}"
LABEL="com.oncloud.awdl-app-watcher"
SUPPORT_DIRECTORY="${HOME}/Library/Application Support/awdl-controller"
AGENT_DIRECTORY="${HOME}/Library/LaunchAgents"
BINARY_TARGET="${SUPPORT_DIRECTORY}/awdl-app-watcher"
PLIST_TARGET="${AGENT_DIRECTORY}/${LABEL}.plist"
LOG_TARGET="${SUPPORT_DIRECTORY}/awdl-app-watcher.log"

if [ "$(id -u)" -eq 0 ]; then
	echo "install-agent.sh must NOT run as root. A LaunchAgent belongs to the user session." >&2
	exit 1
fi

for required in "awdl-app-watcher" "${LABEL}.plist"; do
	if [ ! -f "${SOURCE_DIRECTORY}/${required}" ]; then
		echo "missing ${SOURCE_DIRECTORY}/${required}" >&2
		exit 1
	fi
done

mkdir -p "${SUPPORT_DIRECTORY}" "${AGENT_DIRECTORY}"

# Stop the old agent before the binary is replaced.
launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true

install -m 755 "${SOURCE_DIRECTORY}/awdl-app-watcher" "${BINARY_TARGET}"

# The plist ships with placeholders because a LaunchAgent needs absolute paths
# and the home directory is only known here.
sed -e "s|AGENT_BINARY_PATH|${BINARY_TARGET}|" \
	-e "s|AGENT_LOG_PATH|${LOG_TARGET}|" \
	"${SOURCE_DIRECTORY}/${LABEL}.plist" >"${PLIST_TARGET}"

if [ ! -f "${SUPPORT_DIRECTORY}/watched-apps.json" ]; then
	echo '[]' >"${SUPPORT_DIRECTORY}/watched-apps.json"
fi

launchctl bootstrap "gui/$(id -u)" "${PLIST_TARGET}"

echo "awdl-app-watcher installed"
