#!/bin/sh
# Runs every root-level check for the helper in one go, so the administrator
# password is needed only once.
#
# Usage: sudo ./verify-all.sh

set -u

HELPER_DIRECTORY="$(cd "$(dirname "$0")" && pwd)"
BUILD_DIRECTORY="${HELPER_DIRECTORY}/build"
STAGING="/tmp/awdl-verify-staging"
NORMAL_USER="${SUDO_USER:-$(stat -f '%Su' /dev/console)}"
TOTAL=0

if [ "$(id -u)" -ne 0 ]; then
	echo "verify-all.sh must run as root. Use: sudo ./verify-all.sh" >&2
	exit 1
fi

printf '\n==================== DAEMON BEHAVIOR ====================\n'
sh "${HELPER_DIRECTORY}/test-helper.sh" "${BUILD_DIRECTORY}/awdl-controller"
TOTAL=$((TOTAL + $?))

printf '\n==================== INSTALL AND LAUNCHD ====================\n'
rm -rf "${STAGING}"
mkdir -p "${STAGING}"
tar -xzf "${BUILD_DIRECTORY}"/awdl-controller-helper-v*.tar.gz -C "${STAGING}"
sh "${HELPER_DIRECTORY}/verify-install.sh" "${STAGING}" "${NORMAL_USER}"
TOTAL=$((TOTAL + $?))
rm -rf "${STAGING}"

printf '\n==================== SUMMARY ====================\n'
if [ "${TOTAL}" -eq 0 ]; then
	printf 'ALL ROOT CHECKS PASSED\n'
else
	printf '%s CHECK(S) FAILED\n' "${TOTAL}"
fi
exit "${TOTAL}"
