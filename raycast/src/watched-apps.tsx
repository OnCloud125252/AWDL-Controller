import {
  Action,
  ActionPanel,
  Application,
  Icon,
  List,
  getApplications,
  showToast,
  Toast,
} from "@raycast/api";
import { showFailureToast, useCachedPromise } from "@raycast/utils";

import { readWatchedApps, writeWatchedApps } from "./lib/watched-apps";

interface WatchedAppsData {
  applications: Application[];
  watched: string[];
}

async function loadWatchedAppsData(): Promise<WatchedAppsData> {
  // One load avoids a second render and the layout shift that comes with it.
  const [applications, watched] = await Promise.all([
    getApplications(),
    readWatchedApps(),
  ]);
  return {
    applications: applications.filter(
      (application) => application.bundleId !== undefined,
    ),
    watched,
  };
}

export default function Command() {
  const { data, isLoading, revalidate } = useCachedPromise(
    loadWatchedAppsData,
    [],
    { keepPreviousData: true },
  );

  const applications = data?.applications ?? [];
  const watched = data?.watched ?? [];
  const watchedSet = new Set(
    watched.map((identifier) => identifier.toLowerCase()),
  );

  const watchedApplications = applications.filter((application) =>
    watchedSet.has((application.bundleId ?? "").toLowerCase()),
  );
  const otherApplications = applications.filter(
    (application) =>
      !watchedSet.has((application.bundleId ?? "").toLowerCase()),
  );

  async function toggleApplication(application: Application) {
    const bundleIdentifier = application.bundleId;
    if (bundleIdentifier === undefined) {
      return;
    }

    const isWatched = watchedSet.has(bundleIdentifier.toLowerCase());
    const next = isWatched
      ? watched.filter(
          (identifier) =>
            identifier.toLowerCase() !== bundleIdentifier.toLowerCase(),
        )
      : [...watched, bundleIdentifier];

    try {
      await writeWatchedApps(next);
      revalidate();
      await showToast({
        style: Toast.Style.Success,
        title: isWatched
          ? `Stopped watching ${application.name}`
          : `Watching ${application.name}`,
        message: `${next.length} app${next.length === 1 ? "" : "s"} watched`,
      });
    } catch (error) {
      await showFailureToast(error, {
        title: "Could not save the watched list",
      });
    }
  }

  async function clearAll() {
    try {
      await writeWatchedApps([]);
      revalidate();
      await showToast({
        style: Toast.Style.Success,
        title: "Watched list cleared",
        message: `${watched.length} app${watched.length === 1 ? "" : "s"} removed`,
      });
    } catch (error) {
      await showFailureToast(error, {
        title: "Could not clear the watched list",
      });
    }
  }

  function itemActions(application: Application, isWatched: boolean) {
    return (
      <ActionPanel>
        <Action
          icon={isWatched ? Icon.MinusCircle : Icon.PlusCircle}
          title={isWatched ? "Stop Watching" : "Watch This App"}
          onAction={() => toggleApplication(application)}
        />
        <Action
          icon={Icon.ArrowClockwise}
          title="Refresh"
          shortcut={{ modifiers: ["cmd"], key: "r" }}
          onAction={revalidate}
        />
        {watched.length > 0 && (
          <Action
            icon={Icon.Trash}
            title="Clear Watched List"
            style={Action.Style.Destructive}
            shortcut={{ modifiers: ["cmd", "shift"], key: "delete" }}
            onAction={clearAll}
          />
        )}
      </ActionPanel>
    );
  }

  return (
    <List
      isLoading={isLoading}
      navigationTitle="Watched Apps"
      searchBarPlaceholder={`${watched.length} app${watched.length === 1 ? "" : "s"} block AWDL while running`}
    >
      <List.Section title="Watched" subtitle={`${watchedApplications.length}`}>
        {watchedApplications.map((application) => (
          <List.Item
            key={application.bundleId}
            icon={{ fileIcon: application.path }}
            title={application.name}
            subtitle="Blocks AWDL while running"
            accessories={[{ tag: "Watching" }]}
            actions={itemActions(application, true)}
          />
        ))}
      </List.Section>

      <List.Section title="All Apps" subtitle={`${otherApplications.length}`}>
        {otherApplications.map((application) => (
          <List.Item
            key={application.bundleId}
            icon={{ fileIcon: application.path }}
            title={application.name}
            actions={itemActions(application, false)}
          />
        ))}
      </List.Section>
    </List>
  );
}
