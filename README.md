# T3 Plugins

Launch your installed T3 Code with a plugin manager, or use the original shortcut for the bundled UI. Both use your existing projects, threads, settings and providers. Fully quit one before opening the other, including the tray or macOS menu bar.

## Install

Install [T3 Code](https://t3.codes/docs/install), [Node.js 22+ with npm](https://nodejs.org/) and Git first. Choose the channel you already use. Run one command in a folder you plan to keep. The commands work on **Linux and macOS Terminal** and in **Windows Command Prompt or PowerShell 7+**.

**Stable**

```sh
git clone --depth 1 https://github.com/i3130002/t3-plugins.git && node t3-plugins/desktop.mjs install stable
```

**Nightly**

```sh
git clone --depth 1 https://github.com/i3130002/t3-plugins.git && node t3-plugins/desktop.mjs install nightly
```

1. Quit T3 Code. Copy the frontend folder path printed by the installer.
2. Open **T3 Plugins** from the Linux applications menu, Windows Start menu or your Mac’s `~/Applications` folder. Wait for the desktop to open.
3. Select **View → Use Custom Frontend…** (Alt shows the menu on Linux and Windows). Paste the path, then select **Trust and Use**. Only trust a checkout you control. The frontend runs with your desktop permissions. This replaces any previous custom frontend selection.
4. Open **Settings → Plugins**. The five examples start off. Review the permissions before enabling one.

**Already cloned?** Run `node desktop.mjs install stable` or `node desktop.mjs install nightly` inside the checkout. Append a quoted absolute executable path for a custom location, an `.AppImage` or a macOS `.app`. To launch from a terminal, run `node desktop.mjs`.

**Compatibility** — The launcher targets x64 and ARM64 with a matching T3 desktop build. The Linux desktop has been tested interactively on x64. Windows, macOS and ARM64 desktop sessions still need native verification. Installing third-party plugins from URLs also requires Python 3.10+ (`python3` on Unix, `python` on Windows).

## Demos

<details open>
<summary><strong>TurnCost · 0:41</strong></summary>

https://github.com/user-attachments/assets/7d845779-7011-4f3d-b729-3b32ec8a2a5f

</details>

<details>
<summary><strong>Install alongside T3 Code · 1:10</strong></summary>

https://github.com/user-attachments/assets/be96ca70-0723-412a-bef8-b6ecebcd646a

</details>

<details>
<summary><strong>Project Pulse · 0:41</strong></summary>

https://github.com/user-attachments/assets/0cace70c-ec3a-4100-952d-52283f9a07f4

</details>

<details>
<summary><strong>Thread Badges · 0:41</strong></summary>

https://github.com/user-attachments/assets/f64012b0-7128-4cfc-a65b-51ddfa2b7768

</details>

<details>
<summary><strong>Usage Dashboard · 0:41</strong></summary>

https://github.com/user-attachments/assets/aae9c26b-c950-484e-9035-a39119d5edd3

</details>

<details>
<summary><strong>Review permissions and enable plugins · 0:10</strong></summary>

https://github.com/user-attachments/assets/d79bc220-ff9a-4479-a832-5e78e36e4bef

</details>

<details>
<summary><strong>Prompt Ink · 0:09</strong></summary>

https://github.com/user-attachments/assets/790bd832-b145-48c8-a7b7-d5d06306206d

</details>

I wanted to know what each answer in T3 Code would cost at API rates. The context meter couldn't tell me that, so I put a price next to the timestamp. Then I wanted a way to turn it off.

## Updates and recovery

T3 updates normally. On launch, T3 Plugins checks the desktop archive, patcher and cached assets, then rebuilds a separate copy if needed. It reads [OpenRouter prices](https://openrouter.ai/models) for cost estimates. The original app files stay untouched. The launcher opens the original UI if it cannot prepare the frontend. A T3 update that changes the data or interface can still require a patcher update.

To update T3 Plugins, quit the app, run `git pull --ff-only` inside the checkout and rerun the install command for your channel. Keep the checkout in place. Existing plugin folders and approvals are preserved.

The launcher publishes a [temporary frontend](https://t3.codes/docs/custom-frontends) only while running. After quitting, the normal T3 shortcut uses the bundled UI because the saved folder is absent. **View → Restore Bundled Frontend** forgets the selection. Repeat first-run approval after clearing it, moving the checkout or recovering from a full crash that cleared the selection.

**Installing with an agent?** Give it [these instructions](docs/agent-install.md). No agent is required to install or use plugins.

## Optional side-by-side mode

The installation video shows the separate Linux x64 test mode. Use `./install.sh --isolated` and `./start.sh` in a separate checkout for a pinned Nightly with its own profile. It requires Python 3, curl, dpkg-deb, sha256sum, flock and X11 or XWayland. Only this mode requires pairing.

1. Leave the original T3 Code window running. In the new window, **This computer is off** is expected. Its own server is disabled.
2. In a separate terminal, use your **original** T3 CLI to create a one-time link. This example uses the default local port. If your server uses a different port, substitute it.

   ```bash
   t3 auth pairing create --base-url http://127.0.0.1:3773 --label "T3 Plugins" --ttl 5m
   ```

3. In the new window, open **Settings → Environments → Add environment → Remote link**. Paste the complete **Pair URL** into **Host**. The pairing code should fill itself in. Choose **Add environment**.
4. Open the same thread in both windows. The second window remembers the connection. Keep the pairing URL private. Anyone who uses it first can get access to your server.

**Both windows now work on live data.** Sending a message, changing a project or deleting a thread affects both. Your desktop preferences and plugin approvals stay separate. You can revoke the paired client in the original window under **Settings → Sharing & access**.

## Turn on a plugin

Click the puzzle piece beside **Usage**, or open **Settings → Plugins**. The red number counts packages awaiting review. Pick **Review & enable**, read the permissions, then choose **Approve & enable**. You can hide the shortcut in that same section.

![Reviewing TurnCost permissions, enabling it and switching it off](docs/media/manager.gif)

**TurnCost** adds the response estimate next to the timestamp and a total under the model picker. Hover over either price for the breakdown. The demo uses sample messages and token counts.

- Input covers every model call in the turn, including context and tool results. A short question can generate a lot of input.
- The estimate separates fresh input, cache reads, cache writes and output. Reasoning is already part of output. The savings line compares the estimate with paying full input rates.
- A dash means there's no usable price yet. **Partial** means some turns couldn't be priced. Missing cache counters count as zero. The estimate uses base rates at setup time and omits tier adjustments, tool fees and unreported work. It won't match a subscription bill.

**Prompt Ink** underlines “Ask anything” and makes the second word black. It only styles the empty English prompt. The plugin never receives your draft. The clip shows it switching on and off in a sample composer.

![Prompt Ink toggled on and off](docs/media/prompt.gif)

## Sidebar plugins

Each video starts with an empty Plugins list. We copy one plugin from the checkout, refresh the list, review its permissions and enable it. Only that plugin runs in the demo. The projects, messages and usage numbers are samples.

| Plugin | Where to look | Full window |
| --- | --- | --- |
| Project Pulse | Expand a project in the folder layout. Its summary counts running threads, agents and requests for attention among the visible rows. | [Video](docs/media/project-pulse.mp4) · [Screenshot](docs/media/project-pulse.png) |
| Thread Badges | Each sidebar thread gets a status dot. Open a thread to load its estimate. A dot without a price means no estimate is available. | [Video](docs/media/thread-badges.mp4) · [Screenshot](docs/media/thread-badges.png) |
| Usage Dashboard | Open the thread details panel for total cost, cache hit rate, input and output tokens, and estimated savings. | [Video](docs/media/usage-dashboard.mp4) · [Screenshot](docs/media/usage-dashboard.png) |

To migrate from the isolated profile, quit both apps and rerun the installer for your installed channel. Old profile files stay in the checkout.

## Installing other plugins

Paste a public GitHub repository URL or a direct HTTPS ZIP URL into **Settings → Plugins**. The repository needs a compatible manifest and entry file at its root. ZIP files can also have one enclosing directory. Installs use a new folder and never overwrite another plugin. For a local example, put the two files in `~/.t3/plugins/<id>/` and click **Refresh**.

The manager supports pricing, sidebar widgets, layout presets and placeholder styling. [See the plugin contract](host/README.md) for the permissions and examples. By default, plugins run in QuickJS and the host renders their output. File changes require fresh approval. A matching hash doesn't establish who wrote the code.

**Native plugins can do anything your desktop account can do.** They require separate terminal approval for each launch. Only run code you trust. Disabling it cannot undo changes or guarantee that background processes stop.

## Troubleshooting and removal

- **No prices** — Check that TurnCost says **Running**. Open a completed thread with usage data. Some providers and older threads don't supply it.
- **Pairing failed** — Check the original server's port and create a fresh link. Use the Host field for the full URL. You don't need LAN access.
- **Missing plugin manager** — Fully quit T3, then run `node desktop.mjs` in a terminal. Check for a compatibility warning or use the printed path to repeat approval. If the frontend freezes, choose **View → Restore Bundled Frontend**.
- **Remove a plugin** — Uninstall moves its folder to a hidden recovery directory under `~/.t3/plugins/`. Use **Disable all** to stop everything without moving files.
- **Remove T3 Plugins** — Choose **View → Restore Bundled Frontend**, quit T3 and delete the T3 Plugins shortcut from your Start menu, `~/Applications` or `${XDG_DATA_HOME:-$HOME/.local/share}/applications` (`t3-plugins.desktop`). Remove this checkout. For isolated mode, also revoke the pairing in the original app. Keep the original `~/.t3` folder.
