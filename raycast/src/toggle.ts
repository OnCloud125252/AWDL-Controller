import { showHUD } from "@raycast/api";

import { allow, block, getStatus, isSetupError } from "./lib/helper-client";
import { refreshMenuBar } from "./lib/refresh";

export default async function Command() {
  try {
    const status = await getStatus();

    if (status.mode === "blocked") {
      await allow();
      await showHUD("AWDL allowed · AirDrop and Handoff work again");
    } else {
      await block();
      await showHUD("AWDL blocked · AirDrop and Handoff are off");
    }

    await refreshMenuBar();
  } catch (error) {
    // A no-view command has no panel to host a toast, so the HUD carries the
    // whole message.
    if (isSetupError(error)) {
      await showHUD(
        "AWDL helper is not ready · Open AWDL Status to install it",
      );
      return;
    }
    await showHUD(
      `AWDL toggle failed · ${error instanceof Error ? error.message : "Unknown error"}`,
    );
  }
}
