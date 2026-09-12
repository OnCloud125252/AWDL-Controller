import {
  Color,
  Icon,
  LaunchType,
  MenuBarExtra,
  launchCommand,
  openCommandPreferences,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";

import {
  BLOCK_PRESETS_IN_MINUTES,
  formatMinutes,
  formatUntil,
} from "./lib/duration";
import {
  BootPolicy,
  allow,
  block,
  getStatus,
  setBootPolicy,
} from "./lib/helper-client";
import { refreshMenuBar } from "./lib/refresh";

const BOOT_POLICY_LABELS: Record<BootPolicy, string> = {
  remember: "Remember the last state",
  blocked: "Always blocked",
  allowed: "Always allowed",
};

async function openStatus() {
  await launchCommand({ name: "status", type: LaunchType.UserInitiated });
}

async function openWatchedApps() {
  await launchCommand({ name: "watched-apps", type: LaunchType.UserInitiated });
}

export default function Command() {
  const {
    data: status,
    error,
    isLoading,
    revalidate,
  } = useCachedPromise(getStatus, [], { keepPreviousData: true });

  async function run(action: () => Promise<unknown>) {
    await action();
    revalidate();
    await refreshMenuBar();
  }

  if (error) {
    return (
      <MenuBarExtra
        icon={{ source: Icon.Warning, tintColor: Color.Orange }}
        isLoading={isLoading}
        tooltip="AWDL helper is not ready"
      >
        <MenuBarExtra.Item title="Helper is not ready" />
        <MenuBarExtra.Item
          icon={Icon.Download}
          title="Open AWDL Status to Install"
          onAction={openStatus}
        />
      </MenuBarExtra>
    );
  }

  const isBlocked = status?.mode === "blocked";
  // The title shows an end time, not a countdown, so nothing has to refresh on
  // a timer. The helper enforces the deadline itself.
  const title =
    isBlocked && status && status.until !== 0
      ? `until ${formatUntil(status.until)}`
      : undefined;

  return (
    <MenuBarExtra
      icon={{
        source: isBlocked ? Icon.WifiDisabled : Icon.Wifi,
        tintColor: isBlocked ? Color.Red : Color.PrimaryText,
      }}
      title={title}
      isLoading={isLoading}
      tooltip={isBlocked ? "AWDL is blocked" : "AWDL is allowed"}
    >
      <MenuBarExtra.Section
        title={isBlocked ? "AWDL is blocked" : "AWDL is allowed"}
      >
        {isBlocked ? (
          <MenuBarExtra.Item
            icon={Icon.Wifi}
            title="Allow AWDL"
            shortcut={{ modifiers: ["cmd"], key: "t" }}
            onAction={() => run(allow)}
          />
        ) : (
          <MenuBarExtra.Item
            icon={Icon.WifiDisabled}
            title="Block AWDL"
            shortcut={{ modifiers: ["cmd"], key: "t" }}
            onAction={() => run(() => block())}
          />
        )}
      </MenuBarExtra.Section>

      <MenuBarExtra.Submenu icon={Icon.Clock} title="Block For">
        {BLOCK_PRESETS_IN_MINUTES.map((minutes) => (
          <MenuBarExtra.Item
            key={minutes}
            icon={Icon.Clock}
            title={formatMinutes(minutes)}
            onAction={() =>
              run(() => block(Math.floor(Date.now() / 1000) + minutes * 60))
            }
          />
        ))}
      </MenuBarExtra.Submenu>

      <MenuBarExtra.Submenu icon={Icon.Power} title="After Reboot">
        {(Object.keys(BOOT_POLICY_LABELS) as BootPolicy[]).map((policy) => (
          <MenuBarExtra.Item
            key={policy}
            icon={status?.boot === policy ? Icon.CheckCircle : Icon.Circle}
            title={BOOT_POLICY_LABELS[policy]}
            onAction={() => run(() => setBootPolicy(policy))}
          />
        ))}
      </MenuBarExtra.Submenu>

      <MenuBarExtra.Section>
        <MenuBarExtra.Item
          icon={Icon.AppWindowList}
          title="Open AWDL Status"
          shortcut={{ modifiers: ["cmd"], key: "s" }}
          onAction={openStatus}
        />
        <MenuBarExtra.Item
          icon={Icon.AppWindowGrid2x2}
          title="Watched Apps"
          // Raycast reserves plain cmd+W for closing the window.
          shortcut={{ modifiers: ["cmd", "shift"], key: "a" }}
          onAction={openWatchedApps}
        />
        <MenuBarExtra.Item
          icon={Icon.ArrowClockwise}
          title="Refresh"
          shortcut={{ modifiers: ["cmd"], key: "r" }}
          onAction={revalidate}
        />
        <MenuBarExtra.Item
          icon={Icon.Gear}
          title="Settings"
          shortcut={{ modifiers: ["cmd"], key: "," }}
          onAction={openCommandPreferences}
        />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
