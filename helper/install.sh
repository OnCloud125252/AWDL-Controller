#!/bin/sh
# Installs or updates the awdl-controller root daemon. Runs as root.
# Usage: install.sh <sourceDirectory>

set -eu

SOURCE_DIRECTORY="${1:?usage: install.sh <sourceDirectory>}"
LABEL="com.oncloud.awdl-controller"
PLIST_NAME="${LABEL}.plist"
PLIST_TARGET="/Library/LaunchDaemons/${PLIST_NAME}"

if [ "$(id -u)" -ne 0 ]; then
	echo "install.sh must run as root" >&2
	exit 1
fi

for required in "awdl-controller" "${PLIST_NAME}"; do
	if [ ! -f "${SOURCE_DIRECTORY}/${required}" ]; then
		echo "missing ${SOURCE_DIRECTORY}/${required}" >&2
		exit 1
	fi
done

# An update must stop the running daemon before the binary is replaced.
launchctl bootout "system/${LABEL}" 2>/dev/null || true

install -d -o root -g wheel -m 755 /usr/local/bin
install -d -o root -g wheel -m 755 /var/db/awdl-controller
install -o root -g wheel -m 755 "${SOURCE_DIRECTORY}/awdl-controller" /usr/local/bin/awdl-controller
install -o root -g wheel -m 644 "${SOURCE_DIRECTORY}/${PLIST_NAME}" "${PLIST_TARGET}"

launchctl bootstrap system "${PLIST_TARGET}"

echo "awdl-controller installed"
