#!/bin/sh
# Focused check: does the daemon exit on SIGTERM alone, and does it unlink the
# socket on the way out? Reports process state so a zombie is not mistaken for
# a live process.

set -u

BINARY="${1:?usage: diagnose-signal.sh <binaryPath>}"
SOCKET="/var/run/awdl-controller.sock"

launchctl bootout system/com.oncloud.awdl-controller 2>/dev/null || true
pkill -KILL -f '/awdl-controller$' 2>/dev/null || true
sleep 0.3
rm -f "${SOCKET}"

"${BINARY}" &
PID=$!
sleep 1

echo "started pid=${PID}"
echo "  state before: $(ps -o stat= -p "${PID}" 2>/dev/null || echo none)"
echo "  socket before: $([ -S "${SOCKET}" ] && echo present || echo gone)"
echo "  handler mask: $(ps -o pending=,blocked=,ignored=,caught= -p "${PID}" 2>/dev/null || echo none)"

kill -TERM "${PID}"

elapsed=0
while [ "${elapsed}" -lt 30 ]; do
	state="$(ps -o stat= -p "${PID}" 2>/dev/null || true)"
	case "${state}" in
	"") echo "  reaped after ${elapsed}00 ms"; break ;;
	Z*) echo "  became zombie after ${elapsed}00 ms (exited, awaiting wait)"; break ;;
	esac
	sleep 0.1
	elapsed=$((elapsed + 1))
done

if [ "${elapsed}" -ge 30 ]; then
	echo "  STILL ALIVE after 3 s, state=$(ps -o stat= -p "${PID}" 2>/dev/null)"
fi

echo "  socket after: $([ -S "${SOCKET}" ] && echo present || echo gone)"

wait "${PID}" 2>/dev/null
echo "  exit status: $?"

kill -KILL "${PID}" 2>/dev/null || true
rm -f "${SOCKET}"
ifconfig awdl0 up 2>/dev/null || true
