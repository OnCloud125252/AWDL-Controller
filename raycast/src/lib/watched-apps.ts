import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// The agent reads this file, so the path is part of the contract between them.
const SUPPORT_DIRECTORY = join(
  homedir(),
  "Library",
  "Application Support",
  "awdl-controller",
);
const WATCHED_APPS_FILE = join(SUPPORT_DIRECTORY, "watched-apps.json");

export async function readWatchedApps(): Promise<string[]> {
  try {
    const contents = await readFile(WATCHED_APPS_FILE, "utf8");
    const parsed: unknown = JSON.parse(contents);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {
    // A missing or damaged file means nothing is watched yet.
    return [];
  }
}

/**
 * Replaces the watched list.
 *
 * The write is atomic because the agent watches this file and must never read
 * a half written list.
 */
export async function writeWatchedApps(
  bundleIdentifiers: string[],
): Promise<void> {
  await mkdir(SUPPORT_DIRECTORY, { recursive: true });

  const temporaryFile = `${WATCHED_APPS_FILE}.tmp`;
  await writeFile(temporaryFile, JSON.stringify(bundleIdentifiers, null, 2));
  await rename(temporaryFile, WATCHED_APPS_FILE);
}
