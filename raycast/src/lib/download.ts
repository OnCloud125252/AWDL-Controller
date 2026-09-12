import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { environment } from "@raycast/api";

import { HELPER_SHA256, HELPER_SOURCE } from "./helper-release";

const execFileAsync = promisify(execFile);

export class HelperChecksumError extends Error {
  constructor(expected: string, actual: string) {
    super(
      `The helper download does not match its checksum. Expected ${expected}, got ${actual}.`,
    );
    this.name = "HelperChecksumError";
  }
}

export class HelperDownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HelperDownloadError";
  }
}

/** Where the unpacked helper files wait for the privileged install script. */
export function helperStagingDirectory(): string {
  return join(environment.supportPath, "helper");
}

async function readSource(): Promise<Buffer> {
  // A local path is what `make -C helper stage` produces. It runs through the
  // same checksum and unpack code below, so development and release share one
  // install path.
  if (
    !HELPER_SOURCE.startsWith("http://") &&
    !HELPER_SOURCE.startsWith("https://")
  ) {
    try {
      return await readFile(HELPER_SOURCE);
    } catch {
      throw new HelperDownloadError(
        `Cannot read the helper archive at ${HELPER_SOURCE}.`,
      );
    }
  }

  const response = await fetch(HELPER_SOURCE);
  if (!response.ok) {
    throw new HelperDownloadError(
      `The helper download failed with status ${response.status}.`,
    );
  }
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Fetches the pinned helper archive, checks it, and unpacks it into the
 * extension support directory. Nothing is written when the checksum is wrong.
 */
export async function downloadHelper(): Promise<string> {
  const archive = await readSource();

  const actualChecksum = createHash("sha256").update(archive).digest("hex");
  if (actualChecksum !== HELPER_SHA256) {
    throw new HelperChecksumError(HELPER_SHA256, actualChecksum);
  }

  const stagingDirectory = helperStagingDirectory();
  await rm(stagingDirectory, { recursive: true, force: true });
  await mkdir(stagingDirectory, { recursive: true });

  const archivePath = join(environment.supportPath, "helper.tar.gz");
  await writeFile(archivePath, archive);
  await execFileAsync("/usr/bin/tar", [
    "-xzf",
    archivePath,
    "-C",
    stagingDirectory,
  ]);

  return stagingDirectory;
}
