# Experimental T3 plugin manager

Follow the [desktop setup](../README.md) to install and launch the experimental window. The launcher starts a companion on loopback. The original T3 server needs no changes.

Open **Settings → Plugins** or the puzzle icon beside Usage. Disable stops the runtime. Uninstall moves the package to a hidden `.removed-*` folder under `~/.t3/plugins` for recovery. Refresh rescans the folder.

## Package contract

Use [TurnCost](../plugins/turncost/manifest.json) as an example. A manual install consists of exactly `manifest.json` and `plugin.js` under `~/.t3/plugins/<id>/`. GitHub installs use the default branch of a public repository. Direct HTTPS ZIP links must serve the archive without redirects. Only those two files are installed, with no builds or install scripts.

Pricing plugins declare `usage.read` and one or both of `ui.message.footer` and `ui.composer`. The host supplies numeric counts and public rates in fresh input, cache read, cache write and output order. Implement `price({counts,rates})` returning four numeric USD amounts in that order. The host owns the labels and hover cards.

[Prompt Ink](../plugins/prompt-ink/manifest.json) demonstrates the independent `ui.composer.placeholder` permission. Its `placeholder()` function receives no input and returns a boolean underline flag and a black or inherited accent. Each permission needs a list of reasons. The host rejects other scopes and mixed plugin types.

The companion approves a SHA-256 digest over the ordered JSON array of filename and UTF-8 content pairs, manifest first. Approval lives in `.plugin-state/` outside the package. Editing either file invalidates it at the next check. This detects changes after approval and cannot establish publisher identity. The runtime limits and isolation are experimental and have not received a security audit.

Run `node --test host/registry.test.mjs` to verify the approval lifecycle.
