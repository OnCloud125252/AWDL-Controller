---
name: raycast-extension
description: Traps, component choices, and API references for the Raycast extension in `raycast/`. Read it before you change a command, UI, manifest, or dependency there, or run the `ray` CLI to build, lint, log in, or publish.
---

# Raycast extension

The API references describe `@raycast/api`. When one disagrees with the installed types in `raycast/node_modules/@raycast/api`, trust the types.

## `ray` CLI

- **Run every command in `raycast/`.** `ray` reads the manifest from the current directory. In the repo root, `bunx ray` can also start a globally installed `ray` of another version.
- **Use `bun`, except to publish.** The repo keeps only `bun.lock`, but `ray publish` rejects an extension without `package-lock.json`. Before you publish, run `npm install --package-lock-only` to create or refresh it.
- **`-e dist` does not write to `dist/`.** It selects the build environment. Only `-o dist` sets the output path.
- **Do not add `--skip-types` to a build.** It also skips the TypeScript check, so type errors pass.
- **`author` must be a Raycast Store handle.** `ray lint` looks it up online and reports a 404 for an unknown one. Get the handle with `bunx ray login`, then `bunx ray profile`.
- **`ray lint` accepts only `MIT` in `license`.** It reports any other value as `must be equal to constant`. The license is a decision of the owner, so do not change it to make lint pass.
- **Read the diff after `ray lint --fix`.** `@raycast/prefer-title-case` rewrites names, for example `AWDL` to `Awdl`. To keep the text, put `// eslint-disable-next-line @raycast/prefer-title-case` above the `title` prop.

## React 19 types

- **Keep `@types/react` on the exact version that `@raycast/api` lists in `peerDependencies`.** With React 18 types, the build fails with `Type 'bigint' is not assignable to type 'ReactNode'`.
- **Import the `JSX` namespace:** `import type { JSX } from "react"`. React 19 removed the global one, so `JSX.Element` fails with `Cannot find namespace 'JSX'`.

## Runtime

- **Check `environment.canAccess(AI)` and `environment.canAccess(BrowserExtension)` before use.** AI needs Raycast Pro, and the other needs the Raycast browser extension. Without access, the call asks the user to get it, and throws when the user says no.
- **`interval` works only in `no-view` and `menu-bar` commands.** To preload data for a `view` command, use a second command that fills the shared `Cache`. See [performance.md](references/performance.md).
- **Do not use sync calls such as `execSync` or `readdirSync` while a view is open.** They freeze the UI, even when cached data is on screen.

## Feedback and shortcuts

- **Every action shows its result.** In a view, use an `Animated` toast that changes to `Success`. For an error, hide it, then call `showFailureToast`.
- **In a `no-view` command, use `showHUD`, also for an error.** No window is open, and Raycast turns a toast into a HUD there anyway.
- **Call `confirmAlert` with `Alert.ActionStyle.Destructive` before a destructive action,** and give the action `Action.Style.Destructive`.
- **Every action except the first one in the panel has a `shortcut`,** because Return runs the first one. Use ⌘R to refresh, ⌃X to remove one item, and ⇧⌘⌫ to clear all. `PLAN.md` lists the shortcuts of each command.

## Choose a component

| Need | Use | Reference |
|------|-----|-----------|
| Searchable list of text | `List` | [list.md](references/api/list.md) |
| Gallery of images | `Grid` | [grid.md](references/api/grid.md) |
| User input | `Form` | [form.md](references/api/form.md) |
| Markdown with metadata | `Detail` | [detail.md](references/api/detail.md) |
| Status in the menu bar | `MenuBarExtra`, mode `menu-bar` | [menu-bar-commands.md](references/api/menu-bar-commands.md) |
| Work without UI | mode `no-view` | [package-structure.md](references/package-structure.md) |
| Progress, or an error, in an open view | `showToast` | [toast.md](references/api/toast.md) |
| Result after Raycast closes | `showHUD` | [hud.md](references/api/hud.md) |
| Confirm a destructive action | `confirmAlert` | [alert.md](references/api/alert.md) |
| Data that can be fetched again | `Cache` (sync) | [caching.md](references/api/caching.md) |
| User data that must stay | `LocalStorage` (async) | [storage.md](references/api/storage.md) |

## References

Guides:

- [package-structure.md](references/package-structure.md): manifest, commands, arguments, preferences, `tsconfig.json`, icons
- [performance.md](references/performance.md): instant first paint, background preload, SQLite, optimistic updates

API, in addition to the table above:

- Actions: [action-panel.md](references/api/action-panel.md), [actions.md](references/api/actions.md), [keyboard.md](references/api/keyboard.md)
- Navigation: [navigation.md](references/api/navigation.md), [raycast-window-search-bar.md](references/api/raycast-window-search-bar.md), [command-related-utilities.md](references/api/command-related-utilities.md)
- Look: [colors.md](references/api/colors.md), [icons-images.md](references/api/icons-images.md), [user-interface.md](references/api/user-interface.md)
- System: [clipboard.md](references/api/clipboard.md), [environment.md](references/api/environment.md), [system-utilities.md](references/api/system-utilities.md), [window-management.md](references/api/window-management.md)
- Services: [ai.md](references/api/ai.md), [browser-extension.md](references/api/browser-extension.md), [oauth.md](references/api/oauth.md), [tool.md](references/api/tool.md)
- Settings: [preferences.md](references/api/preferences.md)

Working code in [examples/](examples/):
[list-with-actions](examples/list-with-actions.tsx), [list-with-detail](examples/list-with-detail.tsx), [form-with-validation](examples/form-with-validation.tsx), [detail-with-metadata](examples/detail-with-metadata.tsx), [grid-with-images](examples/grid-with-images.tsx), [data-fetching](examples/data-fetching.tsx), [ai-integration](examples/ai-integration.tsx), [menubar-extra](examples/menubar-extra.tsx)
