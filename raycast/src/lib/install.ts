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
 * A LaunchAgent belongs to the GUI session, so it must load as the user.
 * Running this as root would register the agent in the wrong domain and
 * NSWorkspace would never report an app launch.
 */
async function runAsUser(script: string, argument?: string): Promise<void> {
  const parameters = argument === undefined ? [script] : [script, argument];
  await execFileAsync("/bin/sh", parameters, {
    timeout: ADMIN_TIMEOUT_MILLISECONDS,
  });
}

/**
 * Downloads the pinned build, then installs the root daemon and the per-user
 * app watcher. The same call updates an older build, because both scripts
 * replace their binary and reload their service.
 */
export async function installHelper(): Promise<void> {
  const stagingDirectory = await downloadHelper();
  const script = join(stagingDirectory, "install.sh");

  await runWithAdministratorPrivileges(
    `/bin/sh ${quoteForShell(script)} ${quoteForShell(stagingDirectory)}`,
  );
  await runAsUser(join(stagingDirectory, "install-agent.sh"), stagingDirectory);
}

/** Removes the daemon, the agent, their files, and the daemon state. */
export async function uninstallHelper(): Promise<void> {
  // The staged copy may be gone, so fetch it again to get the scripts.
  const stagingDirectory = await downloadHelper();
  const script = join(stagingDirectory, "uninstall.sh");

  await runAsUser(join(stagingDirectory, "uninstall-agent.sh"));

  await runWithAdministratorPrivileges(`/bin/sh ${quoteForShell(script)}`);
}
