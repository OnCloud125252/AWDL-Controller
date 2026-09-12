#!/bin/sh
# Tests the app watcher without root and without touching the real helper.
#
# A test build of the same source is compiled with the socket and configuration
# paths redirected, so the production file keeps no test-only settings. A mock
# helper records every request the agent makes.

set -u

AGENT_DIRECTORY="$(cd "$(dirname "$0")" && pwd)"
WORK="/tmp/awdl-agent-test"
SOCKET="${WORK}/helper.sock"
REQUEST_LOG="${WORK}/requests.log"
CONFIGURATION="${WORK}/support/watched-apps.json"
TEST_BUNDLE_ID="com.oncloud.awdl-test-app"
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

# shellcheck disable=SC2329  # runs from the trap below
cleanup() {
	[ -n "${AGENT_PID:-}" ] && kill -KILL "${AGENT_PID}" 2>/dev/null
	[ -n "${MOCK_PID:-}" ] && kill -KILL "${MOCK_PID}" 2>/dev/null
	pkill -f "${WORK}/TestApp.app" 2>/dev/null
	true
}
trap cleanup EXIT INT TERM

rm -rf "${WORK}"
mkdir -p "${WORK}/support"

say ""
say "building a test copy with redirected paths"
sed -e "s|\"/var/run/awdl-controller.sock\"|\"${SOCKET}\"|" \
	-e "s|\.appendingPathComponent(\"Library/Application Support/awdl-controller\")|.appendingPathComponent(\"____REPLACED____\")|" \
	"${AGENT_DIRECTORY}/awdl-app-watcher.swift" >"${WORK}/agent.swift"
# Point the configuration at the work directory instead of the real home.
python3 - "${WORK}" <<'PYTHON'
import sys
work = sys.argv[1]
path = work + "/agent.swift"
source = open(path).read()
old = """let configurationDirectory = FileManager.default
    .homeDirectoryForCurrentUser
    .appendingPathComponent("____REPLACED____")"""
new = 'let configurationDirectory = URL(fileURLWithPath: "%s/support")' % work
assert old in source, "path substitution failed"
open(path, "w").write(source.replace(old, new))
PYTHON
xcrun swiftc -O -o "${WORK}/awdl-app-watcher" "${WORK}/agent.swift" 2>&1 | head -5
check "test build compiled" "yes" "$([ -x "${WORK}/awdl-app-watcher" ] && echo yes || echo no)"

say ""
say "building a throwaway app to launch and quit"
# The fixture must be a real, regular GUI app. A shell script in a bundle never
# registers with the window server, and an accessory (LSUIElement) app does not
# raise didLaunchApplicationNotification. Real watched apps, such as games and
# call apps, are regular apps, so this matches production.
APP="${WORK}/TestApp.app"
mkdir -p "${APP}/Contents/MacOS"
cat >"${APP}/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleIdentifier</key><string>${TEST_BUNDLE_ID}</string>
	<key>CFBundleName</key><string>TestApp</string>
	<key>CFBundleExecutable</key><string>TestApp</string>
	<key>CFBundlePackageType</key><string>APPL</string>
</dict>
</plist>
PLIST
cat >"${WORK}/TestApp.swift" <<'SWIFT'
import AppKit
let application = NSApplication.shared
application.setActivationPolicy(.regular)
application.run()
SWIFT
xcrun swiftc -O -o "${APP}/Contents/MacOS/TestApp" "${WORK}/TestApp.swift" 2>&1 | head -5
check "fixture app built" "yes" "$([ -x "${APP}/Contents/MacOS/TestApp" ] && echo yes || echo no)"

say ""
say "starting the mock helper"
python3 "${AGENT_DIRECTORY}/mock-helper.py" "${SOCKET}" "${REQUEST_LOG}" >"${WORK}/mock.log" 2>&1 &
MOCK_PID=$!
attempt=0
while [ ! -S "${SOCKET}" ] && [ "${attempt}" -lt 50 ]; do
	sleep 0.1
	attempt=$((attempt + 1))
done
check "mock helper is listening" "yes" "$([ -S "${SOCKET}" ] && echo yes || echo no)"

helper_mode() { printf 'status\n' | /usr/bin/nc -U "${SOCKET}" | sed -n 's/.*"mode":"\([a-z]*\)".*/\1/p'; }

say ""
say "1. an empty list changes nothing"
echo '[]' >"${CONFIGURATION}"
"${WORK}/awdl-app-watcher" >"${WORK}/agent.log" 2>&1 &
AGENT_PID=$!
sleep 1.5
check "helper still allowed" "allowed" "$(helper_mode)"

say ""
say "2. launching a watched app blocks AWDL"
echo "[\"${TEST_BUNDLE_ID}\"]" >"${CONFIGURATION}"
sleep 1.5
open "${APP}"
sleep 2.5
check "the test app is running" "yes" "$(pgrep -f "${APP}/Contents/MacOS/TestApp" >/dev/null && echo yes || echo no)"
check "helper is blocked" "blocked" "$(helper_mode)"
say "    (requests so far: $(tr '\n' ' ' <"${REQUEST_LOG}"))"

say ""
say "3. quitting the watched app restores the previous mode"
pkill -f "${APP}/Contents/MacOS/TestApp" 2>/dev/null
sleep 2.5
check "helper is allowed again" "allowed" "$(helper_mode)"

say ""
say "4. a user block is preserved across a watched app"
printf 'block\n' | /usr/bin/nc -U "${SOCKET}" >/dev/null
open "${APP}"
sleep 2.5
check "still blocked while the app runs" "blocked" "$(helper_mode)"
pkill -f "${APP}/Contents/MacOS/TestApp" 2>/dev/null
sleep 2.5
# The agent must not undo a block the user made themselves.
check "user block survives the app quitting" "blocked" "$(helper_mode)"
printf 'allow\n' | /usr/bin/nc -U "${SOCKET}" >/dev/null

say ""
say "5. removing the app from the list stops the blocking"
echo '[]' >"${CONFIGURATION}"
sleep 1.5
open "${APP}"
sleep 2.5
check "an unwatched app does not block" "allowed" "$(helper_mode)"
pkill -f "${APP}/Contents/MacOS/TestApp" 2>/dev/null
sleep 1

say ""
say "6. the agent is idle when nothing happens"
CPU="$(ps -o %cpu= -p "${AGENT_PID}" | tr -d ' ')"
check "cpu is near zero" "yes" "$(awk -v value="${CPU}" 'BEGIN { print (value < 5.0) ? "yes" : "no" }')"

say ""
if [ "${FAILURES}" -eq 0 ]; then
	say "ALL AGENT CHECKS PASSED"
else
	say "${FAILURES} CHECK(S) FAILED"
	say "agent log:"
	sed 's/^/    /' "${WORK}/agent.log"
	say "requests seen by the mock helper:"
	sed 's/^/    /' "${REQUEST_LOG}" 2>/dev/null
fi
exit "${FAILURES}"
