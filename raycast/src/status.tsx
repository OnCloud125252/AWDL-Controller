import {
  Action,
  ActionPanel,
  Alert,
  Color,
  Detail,
  Icon,
  LaunchType,
  confirmAlert,
  launchCommand,
  showToast,
  Toast,
} from "@raycast/api";
import { showFailureToast, useCachedPromise } from "@raycast/utils";

import {
  BootPolicy,
  HelperNotInstalledError,
  HelperNotRunningError,
  HelperStatus,
  HelperVersionMismatchError,
  allow,
  block,
  getStatus,
  setBootPolicy,
} from "./lib/helper-client";
import {
  BLOCK_PRESETS_IN_MINUTES,
  formatMinutes,
  formatUntil,
} from "./lib/duration";
import { installHelper, uninstallHelper } from "./lib/install";
import { refreshMenuBar } from "./lib/refresh";

const BOOT_POLICY_LABELS: Record<BootPolicy, string> = {
  remember: "Remember the last state",
  blocked: "Always blocked",
  allowed: "Always allowed",
};

function setupMarkdown(error: Error): string {
  if (error instanceof HelperVersionMismatchError) {
    return [
      "# Update the helper",
      "",
      "This extension needs a newer helper than the one installed.",
      "",
      "Run **Update Helper** below. It asks for your administrator password once.",
    ].join("\n");
  }

  if (error instanceof HelperNotRunningError) {
    return [
      "# The helper stopped",
      "",
      "The helper is installed but is not running.",
      "",
      "Run **Install Helper** below to load it again.",
    ].join("\n");
  }

  return [
    "# Install the helper",
    "",
    "AWDL Controller needs a small background helper to hold `awdl0` down.",
    "macOS raises that interface again within a second, so a plain command cannot hold it.",
    "",
    "Run **Install Helper** below. It downloads the helper, checks it, and asks for your administrator password once.",
    "After that, no password is needed.",
  ].join("\n");
}

function statusMarkdown(status: HelperStatus): string {
  if (status.mode === "blocked") {
    const ending =
      status.until === 0
        ? "until you allow it again"
        : `until ${formatUntil(status.until)}`;
    return [
      `# AWDL is blocked`,
      "",
      `Wi-Fi keeps its channel ${ending}.`,
      "",
      "AirDrop, AirPlay, Handoff, Sidecar, and Universal Control do not work right now.",
    ].join("\n");
  }

  return [
    "# AWDL is allowed",
    "",
    "AirDrop, AirPlay, Handoff, Sidecar, and Universal Control work.",
    "",
    "Wi-Fi may show ping spikes while AWDL scans.",
  ].join("\n");
}

export default function Command() {
  const {
    data: status,
    error,
    isLoading,
    revalidate,
  } = useCachedPromise(getStatus, [], { keepPreviousData: true });

  async function runAction(
    startTitle: string,
    action: () => Promise<unknown>,
    successTitle: (result: HelperStatus) => string,
    successMessage?: (result: HelperStatus) => string | undefined,
  ) {
    const toast = await showToast({
      style: Toast.Style.Animated,
      title: startTitle,
    });
    try {
      const result = (await action()) as HelperStatus;
      toast.style = Toast.Style.Success;
      toast.title = successTitle(result);
      toast.message = successMessage?.(result);
      revalidate();
      await refreshMenuBar();
    } catch (actionError) {
      toast.hide();
      await showFailureToast(actionError, {
        title: startTitle.replace("…", " failed"),
      });
    }
  }

  async function handleInstall() {
    const isUpdate = error instanceof HelperVersionMismatchError;
    const toast = await showToast({
      style: Toast.Style.Animated,
      title: isUpdate ? "Updating helper…" : "Installing helper…",
      message: "Downloading and checking the helper",
    });
    try {
      await installHelper();
      toast.style = Toast.Style.Success;
      toast.title = isUpdate ? "Helper updated" : "Helper installed";
      toast.message = "No password is needed from now on";
      revalidate();
      await refreshMenuBar();
    } catch (installError) {
      toast.hide();
      await showFailureToast(installError, {
        title: isUpdate ? "Update failed" : "Install failed",
      });
    }
  }

  async function handleUninstall() {
    const confirmed = await confirmAlert({
      title: "Remove the AWDL helper?",
      message:
        "AWDL returns to normal macOS behavior. AirDrop and Handoff work again.",
      icon: Icon.Trash,
      primaryAction: {
        title: "Remove Helper",
        style: Alert.ActionStyle.Destructive,
      },
    });
    if (!confirmed) {
      return;
    }

    const toast = await showToast({
      style: Toast.Style.Animated,
      title: "Removing helper…",
    });
    try {
      await uninstallHelper();
      toast.style = Toast.Style.Success;
      toast.title = "Helper removed";
      toast.message = "AWDL is back to normal macOS behavior";
      revalidate();
      await refreshMenuBar();
    } catch (uninstallError) {
      toast.hide();
      await showFailureToast(uninstallError, { title: "Remove failed" });
    }
  }

  const needsSetup = error !== undefined;
  const isUpdate = error instanceof HelperVersionMismatchError;
  const installTitle = isUpdate ? "Update Helper" : "Install Helper";

  const setupActions = (
    <ActionPanel>
      <Action
        icon={Icon.Download}
        title={installTitle}
        onAction={handleInstall}
      />
      <Action
        icon={Icon.ArrowClockwise}
        title="Refresh"
        shortcut={{ modifiers: ["cmd"], key: "r" }}
        onAction={revalidate}
      />
      {!(error instanceof HelperNotInstalledError) && (
        <Action
          icon={Icon.Trash}
          title="Uninstall Helper"
          style={Action.Style.Destructive}
          shortcut={{ modifiers: ["ctrl"], key: "x" }}
          onAction={handleUninstall}
        />
      )}
    </ActionPanel>
  );

  const controlActions = status && (
    <ActionPanel>
      <ActionPanel.Section>
        {status.mode === "blocked" ? (
          <Action
            icon={Icon.Wifi}
            // eslint-disable-next-line @raycast/prefer-title-case
            title="Allow AWDL"
            onAction={() =>
              runAction("Allowing AWDL…", allow, () => "AWDL allowed")
            }
          />
        ) : (
          <Action
            icon={Icon.WifiDisabled}
            // eslint-disable-next-line @raycast/prefer-title-case
            title="Block AWDL"
            onAction={() =>
              runAction(
                "Blocking AWDL…",
                () => block(),
                () => "AWDL blocked",
              )
            }
          />
        )}

        <ActionPanel.Submenu
          icon={Icon.Clock}
          title="Block For…"
          shortcut={{ modifiers: ["cmd"], key: "b" }}
        >
          {BLOCK_PRESETS_IN_MINUTES.map((minutes) => (
            <Action
              key={minutes}
              icon={Icon.Clock}
              title={formatMinutes(minutes)}
              onAction={() =>
                runAction(
                  `Blocking AWDL for ${formatMinutes(minutes)}…`,
                  () => block(Math.floor(Date.now() / 1000) + minutes * 60),
                  () => "AWDL blocked",
                  (result) => `Until ${formatUntil(result.until)}`,
                )
              }
            />
          ))}
        </ActionPanel.Submenu>
      </ActionPanel.Section>

      <ActionPanel.Section>
        <ActionPanel.Submenu
          icon={Icon.Power}
          title="After Reboot…"
          shortcut={{ modifiers: ["cmd", "shift"], key: "b" }}
        >
          {(Object.keys(BOOT_POLICY_LABELS) as BootPolicy[]).map((policy) => (
            <Action
              key={policy}
              icon={status.boot === policy ? Icon.CheckCircle : Icon.Circle}
              title={BOOT_POLICY_LABELS[policy]}
              onAction={() =>
                runAction(
                  "Saving boot setting…",
                  () => setBootPolicy(policy),
                  () => "Boot setting saved",
                  () => BOOT_POLICY_LABELS[policy],
                )
              }
            />
          ))}
        </ActionPanel.Submenu>

        <Action
          icon={Icon.AppWindowGrid2x2}
          title="Watched Apps"
          // Raycast reserves plain cmd+W for closing the window.
          shortcut={{ modifiers: ["cmd", "shift"], key: "a" }}
          onAction={() =>
            launchCommand({
              name: "watched-apps",
              type: LaunchType.UserInitiated,
            })
          }
        />
        <Action
          icon={Icon.ArrowClockwise}
          title="Refresh"
          shortcut={{ modifiers: ["cmd"], key: "r" }}
          onAction={revalidate}
        />
      </ActionPanel.Section>

      <ActionPanel.Section>
        <Action
          icon={Icon.Download}
          title="Reinstall Helper"
          shortcut={{ modifiers: ["cmd"], key: "i" }}
          onAction={handleInstall}
        />
        <Action
          icon={Icon.Trash}
          title="Uninstall Helper"
          style={Action.Style.Destructive}
          shortcut={{ modifiers: ["ctrl"], key: "x" }}
          onAction={handleUninstall}
        />
      </ActionPanel.Section>
    </ActionPanel>
  );

  return (
    <Detail
      isLoading={isLoading}
      navigationTitle="AWDL Status"
      markdown={
        needsSetup ? setupMarkdown(error) : status ? statusMarkdown(status) : ""
      }
      actions={needsSetup ? setupActions : controlActions}
      metadata={
        status && !needsSetup ? (
          <Detail.Metadata>
            <Detail.Metadata.TagList title="Mode">
              <Detail.Metadata.TagList.Item
                text={status.mode === "blocked" ? "Blocked" : "Allowed"}
                color={status.mode === "blocked" ? Color.Red : Color.Green}
              />
            </Detail.Metadata.TagList>
            <Detail.Metadata.Label
              title="Interface"
              text={status.interfaceUp ? "awdl0 is up" : "awdl0 is down"}
              icon={status.interfaceUp ? Icon.Wifi : Icon.WifiDisabled}
            />
            <Detail.Metadata.Label
              title="Blocked Until"
              text={
                status.until === 0 ? "No end time" : formatUntil(status.until)
              }
              icon={Icon.Clock}
            />
            <Detail.Metadata.Separator />
            <Detail.Metadata.Label
              title="Blocks Enforced"
              text={String(status.interventions)}
              icon={Icon.Shield}
            />
            <Detail.Metadata.Label
              title="After Reboot"
              text={BOOT_POLICY_LABELS[status.boot]}
              icon={Icon.Power}
            />
            <Detail.Metadata.Label
              title="Helper Version"
              text={String(status.version)}
              icon={Icon.Cog}
            />
          </Detail.Metadata>
        ) : undefined
      }
    />
  );
}
