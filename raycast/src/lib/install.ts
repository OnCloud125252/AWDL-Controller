import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { downloadHelper } from "./download";

const execFileAsync = promisify(execFile);

// The command travels as an argv item, so no shell quoting is involved.
const ADMIN_SCRIPT = `on run argv
  do shell script item 1 of argv with prompt "AWDL Controller needs administrator privileges to manage the helper" with administrator privileges
end run`;

const ADMIN_TIMEOUT_MILLISECONDS = 120_000;

export class AdminCancelledError extends Error {
  constructor() {
    super("The administrator prompt was cancelled.");
    this.name = "AdminCancelledError";
  }
}

function quoteForShell(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

async function runWithAdministratorPrivileges(command: string): Promise<void> {
  try {
    await execFileAsync(
      "/usr/bin/osascript",
      ["-e", ADMIN_SCRIPT, "--", command],
      {
        timeout: ADMIN_TIMEOUT_MILLISECONDS,
      },
    );
  } catch (error) {
    // osascript reports a cancelled dialog as error -128.
    if (error instanceof Error && /-128/.test(error.message)) {
      throw new AdminCancelledError();
    }
    throw error;
  }
}

/**
 * Downloads the pinned helper, then installs it as a root LaunchDaemon.
 * The same call updates an older helper, because install.sh replaces the
 * binary and reloads the daemon.
 */
export async function installHelper(): Promise<void> {
  const stagingDirectory = await downloadHelper();
  const script = join(stagingDirectory, "install.sh");

  await runWithAdministratorPrivileges(
    `/bin/sh ${quoteForShell(script)} ${quoteForShell(stagingDirectory)}`,
  );
}

/** Removes the daemon, its files, and its state. */
export async function uninstallHelper(): Promise<void> {
  // The staged copy may be gone, so fetch it again to get uninstall.sh.
  const stagingDirectory = await downloadHelper();
  const script = join(stagingDirectory, "uninstall.sh");

  await runWithAdministratorPrivileges(`/bin/sh ${quoteForShell(script)}`);
}
