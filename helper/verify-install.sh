#!/bin/sh
# Installs the helper the way the extension does, then checks that launchd runs
# it and that a normal admin user can drive it without a password.
#
# Usage: sudo ./verify-install.sh <stagingDirectory> <normalUser>

set -u

STAGING="${1:?usage: verify-install.sh <stagingDirectory> <normalUser>}"
NORMAL_USER="${2:?usage: verify-install.sh <stagingDirectory> <normalUser>}"
LABEL="com.oncloud.awdl-controller"
SOCKET="/var/run/awdl-controller.sock"
FAILURES=0

say() { printf '%s\n' "$*"; }

check() {
	if [ "$2" = "$3" ]; then
		say "  PASS  $1"
	else
		say "  FAIL  $1 (expected '$2', got '$3')"
		FAILURES=$((FAILURES + 1))
	fi
}

# Talks to the socket as the unprivileged user, which is the real extension path.
ask_as_user() { sudo -u "${NORMAL_USER}" sh -c "printf '%s\n' '$1' | /usr/bin/nc -U ${SOCKET}"; }

field_as_user() { ask_as_user "$1" | sed -n "s/.*\"$2\":\"\{0,1\}\([^,\"}]*\).*/\1/p"; }

say ""
say "1. install.sh"
sh "${STAGING}/install.sh" "${STAGING}" >/tmp/awdl-install-log.txt 2>&1
check "install.sh succeeded" "0" "$?"
say "  $(cat /tmp/awdl-install-log.txt)"

say ""
say "2. launchd owns the daemon"
attempt=0
while [ ! -S "${SOCKET}" ] && [ "${attempt}" -lt 50 ]; do
	sleep 0.1
	attempt=$((attempt + 1))
done
check "binary installed" "yes" "$([ -x /usr/local/bin/awdl-controller ] && echo yes || echo no)"
check "plist installed" "yes" "$([ -f "/Library/LaunchDaemons/${LABEL}.plist" ] && echo yes || echo no)"
launchctl print "system/${LABEL}" >/tmp/awdl-print.txt 2>&1
check "service is registered" "0" "$?"
check "service state is running" "running" "$(sed -n 's/.*state = \([a-z]*\).*/\1/p' /tmp/awdl-print.txt | head -1)"
check "socket exists" "yes" "$([ -S "${SOCKET}" ] && echo yes || echo no)"

say ""
say "3. an admin user drives it with no password"
check "status answers" "allowed" "$(field_as_user status mode)"
check "block works" "blocked" "$(field_as_user block mode)"
sleep 0.3
check "interface went down" "down" "$(ifconfig awdl0 | sed -n '1s/.*<\([^>]*\)>.*/\1/p' | grep -q 'UP' && echo up || echo down)"
check "allow works" "allowed" "$(field_as_user allow mode)"

say ""
say "4. launchctl bootout stops it cleanly"
launchctl bootout "system/${LABEL}" >/dev/null 2>&1
attempt=0
while [ -S "${SOCKET}" ] && [ "${attempt}" -lt 30 ]; do
	sleep 0.1
	attempt=$((attempt + 1))
done
check "stopped within 3 s" "yes" "$([ "${attempt}" -lt 30 ] && echo yes || echo no)"
check "socket cleaned up" "gone" "$([ -S "${SOCKET}" ] && echo present || echo gone)"

say ""
say "5. reinstall leaves a working daemon"
sh "${STAGING}/install.sh" "${STAGING}" >/dev/null 2>&1
attempt=0
while [ ! -S "${SOCKET}" ] && [ "${attempt}" -lt 50 ]; do
	sleep 0.1
	attempt=$((attempt + 1))
done
check "status answers again" "allowed" "$(field_as_user status mode)"

say ""
if [ "${FAILURES}" -eq 0 ]; then
	say "ALL INSTALL CHECKS PASSED"
	say "The helper is installed and AWDL is allowed."
else
	say "${FAILURES} CHECK(S) FAILED"
fi
exit "${FAILURES}"
