import { LaunchType, launchCommand } from "@raycast/api";

/**
 * Redraws the menu bar icon after a state change.
 *
 * The menu bar command has no refresh interval, so nothing runs in the
 * background. This call is the only thing that keeps the icon current, and it
 * throws when the user disabled that command, which is not an error worth
 * showing.
 */
export async function refreshMenuBar(): Promise<void> {
  try {
    await launchCommand({ name: "menu-bar", type: LaunchType.Background });
  } catch {
    // The menu bar command is disabled. Nothing to redraw.
  }
}
