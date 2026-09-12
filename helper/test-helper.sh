#!/bin/sh
# Runs the helper against the real awdl0 interface and checks every behavior
# the extension depends on. Runs as root. Restores "allowed" at the end.
#
# Usage: sudo ./test-helper.sh <binaryPath>

# No `set -e`: a test harness must run every check and report the total, not
# abort on the first non-zero status. `check` tracks failures and the script
# exits with the failure count.
set -u

BINARY="${1:?usage: test-helper.sh <binaryPath>}"
SOCKET="/var/run/awdl-controller.sock"
STATE_DIRECTORY="/var/db/awdl-controller"
FAILURES=0

if [ "$(id -u)" -ne 0 ]; then
	echo "test-helper.sh must run as root" >&2
	exit 1
fi

say() { printf '%s\n' "$*"; }

check() {
	# check <description> <expected> <actual>
	if [ "$2" = "$3" ]; then
		say "  PASS  $1"
	else
		say "  FAIL  $1 (expected '$2', got '$3')"
		FAILURES=$((FAILURES + 1))
	fi
}

# /usr/bin/nc is pinned because a Homebrew GNU netcat in PATH has no -U flag.
ask() { printf '%s\n' "$1" | /usr/bin/nc -U "${SOCKET}"; }

field() {
	# field <request> <jsonKey>
	ask "$1" | sed -n "s/.*\"$2\":\"\{0,1\}\([^,\"}]*\).*/\1/p"
}

interface_flags() { ifconfig awdl0 2>/dev/null | sed -n '1s/.*flags=[0-9]*<\([^>]*\)>.*/\1/p'; }

interface_is_up() {
	case ",$(interface_flags)," in
	*,UP,*) echo "up" ;;
	*) echo "down" ;;
	esac
}

wait_for_socket() {
	attempt=0
	while [ ! -S "${SOCKET}" ] && [ "${attempt}" -lt 50 ]; do
		sleep 0.1
		attempt=$((attempt + 1))
	done
	return 0
}

start_daemon() {
	"${BINARY}" &
	DAEMON_PID=$!
	wait_for_socket
	if ! kill -0 "${DAEMON_PID}" 2>/dev/null; then
		say "  FAIL  daemon exited during startup"
		FAILURES=$((FAILURES + 1))
	fi
	return 0
}

# A zombie still answers kill -0, so ask ps for the real state instead.
daemon_has_exited() {
	case "$(ps -o stat= -p "${DAEMON_PID}" 2>/dev/null || true)" in
	"" | Z*) return 0 ;;
	*) return 1 ;;
	esac
}

# Returns 0 when SIGTERM alone stopped the daemon, 1 when SIGKILL was needed.
stop_daemon() {
	stopped_cleanly=0
	if [ -n "${DAEMON_PID:-}" ] && kill -0 "${DAEMON_PID}" 2>/dev/null; then
		kill -TERM "${DAEMON_PID}" 2>/dev/null || true
		attempt=0
		while ! daemon_has_exited && [ "${attempt}" -lt 30 ]; do
			sleep 0.1
			attempt=$((attempt + 1))
		done
		# Never let an unresponsive daemon block the rest of the suite.
		if ! daemon_has_exited; then
			stopped_cleanly=1
			kill -KILL "${DAEMON_PID}" 2>/dev/null || true
		fi
		wait "${DAEMON_PID}" 2>/dev/null || true
	fi
	DAEMON_PID=""
	return "${stopped_cleanly}"
}

# shellcheck disable=SC2329  # runs from the trap below
cleanup() {
	stop_daemon
	ifconfig awdl0 up 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# A previous install or a stray daemon would fight this test for the same socket.
launchctl bootout system/com.oncloud.awdl-controller 2>/dev/null || true
pkill -KILL -f '/awdl-controller$' 2>/dev/null || true
sleep 0.3
rm -f "${SOCKET}"
rm -rf "${STATE_DIRECTORY}"

say ""
say "1. startup and socket"
start_daemon
check "socket file exists" "yes" "$([ -S "${SOCKET}" ] && echo yes || echo no)"
check "socket owner is root" "root" "$(stat -f '%Su' "${SOCKET}")"
check "socket group is admin" "admin" "$(stat -f '%Sg' "${SOCKET}")"
check "socket mode is 660" "660" "$(stat -f '%Lp' "${SOCKET}")"
check "starts allowed" "allowed" "$(field status mode)"
check "reports version" "1" "$(field status version)"

say ""
say "2. block"
check "block replies blocked" "blocked" "$(field block mode)"
sleep 0.3
check "interface is down" "down" "$(interface_is_up)"

say ""
say "3. the daemon wins the race against a raise"
# This is exactly what macOS does when a Continuity feature wants AWDL.
ifconfig awdl0 up
sleep 0.5
check "interface forced back down" "down" "$(interface_is_up)"
check "intervention counted" "yes" "$([ "$(field status interventions)" -ge 1 ] && echo yes || echo no)"

say ""
say "4. allow"
check "allow replies allowed" "allowed" "$(field allow mode)"
sleep 0.3
check "interface is up" "up" "$(interface_is_up)"
ifconfig awdl0 up
sleep 0.5
check "interface stays up while allowed" "up" "$(interface_is_up)"

say ""
say "5. timed block expires on its own"
DEADLINE=$(($(date +%s) + 3))
check "timed block replies blocked" "blocked" "$(field "block ${DEADLINE}" mode)"
check "deadline is stored" "${DEADLINE}" "$(field status until)"
sleep 0.3
check "interface is down" "down" "$(interface_is_up)"
sleep 4
check "mode returned to allowed" "allowed" "$(field status mode)"
check "deadline cleared" "0" "$(field status until)"
check "interface is up again" "up" "$(interface_is_up)"

say ""
say "6. a deadline in the past is rejected"
check "rejects stale deadline" "false" "$(ask "block $(($(date +%s) - 10))" | sed -n 's/.*"ok":\([a-z]*\).*/\1/p')"

say ""
say "7. bad input"
check "rejects unknown command" "unknown command" "$(field nonsense error)"
check "rejects bad boot policy" "bad boot policy" "$(field "boot sideways" error)"

say ""
say "8. boot policy blocked survives a restart"
ask "boot blocked" >/dev/null
ask allow >/dev/null
stop_daemon
start_daemon
check "restarted as blocked" "blocked" "$(field status mode)"
sleep 0.3
check "interface is down" "down" "$(interface_is_up)"

say ""
say "9. boot policy remember survives a restart"
ask "boot remember" >/dev/null
ask block >/dev/null
stop_daemon
start_daemon
check "remembered blocked" "blocked" "$(field status mode)"
ask allow >/dev/null
stop_daemon
start_daemon
check "remembered allowed" "allowed" "$(field status mode)"

say ""
say "10. an expired deadline does not survive a restart"
ask "boot remember" >/dev/null
ask "block $(($(date +%s) + 2))" >/dev/null
stop_daemon
sleep 3
start_daemon
check "expired deadline became allowed" "allowed" "$(field status mode)"

say ""
say "11. boot policy allowed survives a restart"
ask "boot allowed" >/dev/null
ask block >/dev/null
stop_daemon
start_daemon
check "restarted as allowed" "allowed" "$(field status mode)"

say ""
say "12. SIGTERM works even when the parent blocked it"
# A signal mask survives exec, so a parent that blocks SIGTERM would leave the
# handler installed but never running, and launchctl bootout would stall.
python3 -c 'import os, signal, sys
signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
os.execv(sys.argv[1], [sys.argv[1]])' "${BINARY}" &
DAEMON_PID=$!
wait_for_socket
sleep 0.3
if stop_daemon; then
	check "exits on SIGTERM with an inherited blocked mask" "yes" "yes"
else
	check "exits on SIGTERM with an inherited blocked mask" "yes" "no, needed SIGKILL"
fi

say ""
say "13. SIGTERM cleans up"
start_daemon
ask "boot remember" >/dev/null
# launchctl bootout sends SIGTERM, so ignoring it would stall every update.
if stop_daemon; then
	check "exits on SIGTERM alone" "yes" "yes"
else
	check "exits on SIGTERM alone" "yes" "no, needed SIGKILL"
fi
check "socket file removed" "gone" "$([ -S "${SOCKET}" ] && echo present || echo gone)"

say ""
if [ "${FAILURES}" -eq 0 ]; then
	say "ALL CHECKS PASSED"
else
	say "${FAILURES} CHECK(S) FAILED"
fi
exit "${FAILURES}"
