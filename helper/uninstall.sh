#!/bin/sh
# Removes the awdl-controller root daemon and all its files. Runs as root.

set -eu

LABEL="com.oncloud.awdl-controller"
PLIST_TARGET="/Library/LaunchDaemons/${LABEL}.plist"

if [ "$(id -u)" -ne 0 ]; then
	echo "uninstall.sh must run as root" >&2
	exit 1
fi

launchctl bootout "system/${LABEL}" 2>/dev/null || true

rm -f "${PLIST_TARGET}"
rm -f /usr/local/bin/awdl-controller
rm -f /var/run/awdl-controller.sock
rm -f /var/log/awdl-controller.log
rm -rf /var/db/awdl-controller

echo "awdl-controller removed"
