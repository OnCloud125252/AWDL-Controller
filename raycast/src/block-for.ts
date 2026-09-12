import { LaunchProps, showHUD } from "@raycast/api";

import {
  DurationFormatError,
  formatUntil,
  parseDuration,
} from "./lib/duration";
import { block, isSetupError } from "./lib/helper-client";
import { refreshMenuBar } from "./lib/refresh";

interface BlockForArguments {
  duration: string;
}

export default async function Command(
  props: LaunchProps<{ arguments: BlockForArguments }>,
) {
  try {
    const until = parseDuration(props.arguments.duration);
    await block(until);
    await showHUD(`AWDL blocked until ${formatUntil(until)}`);
    await refreshMenuBar();
  } catch (error) {
    if (error instanceof DurationFormatError) {
      await showHUD(error.message);
      return;
    }
    if (isSetupError(error)) {
      await showHUD(
        "AWDL helper is not ready · Open AWDL Status to install it",
      );
      return;
    }
    await showHUD(
      `AWDL block failed · ${error instanceof Error ? error.message : "Unknown error"}`,
    );
  }
}
