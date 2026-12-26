# Experimental T3 plugin manager

Follow the [desktop setup](../README.md) to launch the installed desktop with a temporary frontend or use the optional isolated profile. The launcher starts a companion on loopback. The original T3 server needs no changes.

Open **Settings → Plugins** or the puzzle icon beside Usage. Disable stops the runtime. Uninstall moves the package to a hidden `.removed-*` folder under `~/.t3/plugins` for recovery. Refresh rescans the folder.

## Package contract

Use [TurnCost](../plugins/turncost/manifest.json) as an example. A manual install consists of exactly `manifest.json` and `plugin.js` under `~/.t3/plugins/<id>/`. GitHub installs use the default branch of a public repository. Direct HTTPS ZIP links must serve the archive without redirects. Only those two files are installed, with no builds or install scripts.

Pricing plugins declare `usage.read` and one or both of `ui.message.footer` and `ui.composer`. The host supplies numeric counts and public rates in fresh input, cache read, cache write and output order. Implement `price({counts,rates})` returning four numeric USD amounts in that order. The host owns the labels and hover cards.

[Prompt Ink](../plugins/prompt-ink/manifest.json) demonstrates the independent `ui.composer.placeholder` permission. Its `placeholder()` function receives no input and returns a boolean underline flag and a black or inherited accent. Each permission needs a list of reasons. Settings separates these author statements from the [host permission definitions](permissions.mjs).

Sidebar plugins implement `view(scope)`. The host calls it once per approved sidebar slot and validates the returned colors and metrics. The first enabled package in directory order gets that slot.

- [Project Pulse](../plugins/project-pulse/plugin.js) uses `ui.sidebar.project` alone. The host counts visible running threads, adds running subagents to the agent count and flags attention or failure states.
- [Thread Badges](../plugins/thread-badges/plugin.js) uses `ui.sidebar.thread` and `usage.read`. The host applies the palette and matches prices to loaded threads by environment and thread ID.
- [Usage Dashboard](../plugins/usage-dashboard/plugin.js) uses `ui.sidebar.right` and `usage.read`. The host renders the selected metrics for the current thread.

Both pricing widgets implement `price()`. Neither receives thread names, identifiers or chat content. Colors are limited to teal, amber, rose and slate.

## Combining permissions

Request individual keys whenever possible. For example, declare `"ui.thread.width": ["Keep long replies readable"]` inside `permissions` and implement the following function in your plugin.

```js
function layout() {
  return {"ui.thread.width": "compact"};
}
```

The host accepts `compact` and `relaxed` for `ui.thread.width`, `ui.thread.spacing` and `ui.sidebar.spacing`. These change assistant reply width, paragraph line height and sidebar row padding respectively. They cannot inject CSS or read content. Disabling the plugin removes its rules.

The groups `ui.thread.*`, `ui.sidebar.*` and `sandbox.*` expand into individual permissions at review time. A change in group membership invalidates approval. Avoid overlapping requests. Implement every requested feature. Both sidebar and sandbox groups include pricing widgets, so the sidebar group also needs an explicit `usage.read`. The sandbox group includes it already. No group grants native execution.

## Unrestricted execution

A native plugin requests only `native.execute`. Its entry runs as a separate Node ES module with the plugin folder as its working directory. This gives it your account's privileges, including access to credentials, files and network. It does not inject code into the desktop window.

After inspecting the files, launch from a terminal with `node desktop.mjs --native plugin-id` (or `./start.sh --native plugin-id` in isolated Linux mode). Verify the folder and digest, then type the requested confirmation. In Settings, review the plugin and choose **Run unrestricted code**. The grant is bound to the reviewed files and consumed on launch. Normal startup never restores native processes. Disable attempts to stop the process group on Unix or the child process on Windows. Code can persist independently or change host files, so only approve trusted packages.

The companion approves a SHA-256 digest over the ordered JSON array of filename and UTF-8 content pairs, manifest first. Approval lives in `.plugin-state/` outside the package. Editing either file invalidates it at the next check. This detects changes after approval and cannot establish publisher identity. The runtime limits and isolation are experimental and have not received a security audit.

Run `node --test host/registry.test.mjs` to verify the approval lifecycle.
