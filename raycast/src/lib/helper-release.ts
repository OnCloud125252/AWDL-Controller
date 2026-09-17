/**
 * The exact helper build this extension talks to.
 *
 * The extension pins one release instead of tracking "latest", so the checksum
 * below stays meaningful. After publishing a new helper tag, update all three
 * values together. Run `make -C helper pin` to print them.
 *
 * HELPER_SOURCE may be an https URL or an absolute path to a local tarball.
 * The local form is what `make -C helper pin` reports for development, and it
 * runs through the same checksum and unpack code as a release download.
 */
export const HELPER_VERSION = 1;

export const HELPER_SOURCE =
  "https://github.com/OnCloud125252/AWDL-Controller/releases/download/helper-v1/awdl-controller-helper-v1.tar.gz";

export const HELPER_SHA256 =
  "7bfb38b9b2aeb044d59ad76b372eed141d3260b67f956072c2c95f2440be54eb";
