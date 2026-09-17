/**
 * The exact helper build this extension talks to.
 *
 * The extension pins one release instead of tracking "latest", so the checksum
 * below stays meaningful. After publishing a new helper tag, read the SHA-256
 * from the release notes and update all three values together.
 *
 * The archive is repeatable on one machine, but a different Xcode produces a
 * different binary. So the published release, not a local build, is the value
 * to pin. Run `make -C helper pin` only to test a local build.
 *
 * HELPER_SOURCE may be an https URL or an absolute path to a local tarball.
 * The local form is what `make -C helper pin` reports for development, and it
 * runs through the same checksum and unpack code as a release download.
 */
export const HELPER_VERSION = 1;

export const HELPER_SOURCE =
  "https://github.com/OnCloud125252/AWDL-Controller/releases/download/helper-v1/awdl-controller-helper-v1.tar.gz";

export const HELPER_SHA256 =
  "04d054cb2dff11801888a47035b36eec536969c15eb773386ce758e21f6fc7a4";
