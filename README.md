# T3 Plugins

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

This repo gives you a second T3 Code window with a plugin manager. Keep your usual window open. You can connect both to the same server and compare the same thread side by side.

**Experimental · Linux x86-64 · X11 or XWayland.** This is an unofficial project. It uses the [custom frontend option in T3 Code](https://t3.codes/docs/custom-frontends) and a [specific Nightly build](https://github.com/pingdotgg/t3code/releases/tag/v0.1.18-nightly.20261224.6717). I tested it on Linux with Node 24. Other Nightlies can change how thread data reaches the UI.

## Try it

You'll need a working T3 Code desktop install, Node.js 22 or newer, npm, Python 3.10+, Git, curl, dpkg-deb, sha256sum and flock. Run this as your usual desktop user.

```bash
git clone https://github.com/i3130002/t3-plugins.git
cd t3-plugins
./install.sh
./start.sh
```

The installer downloads the pinned Linux desktop package, checks its SHA-256, unpacks it locally and prepares a copy of the frontend. It also fetches public [OpenRouter prices](https://openrouter.ai/models) and copies two examples to `~/.t3/plugins/`. Existing plugin folders are left alone. Both examples start off.

Keep that terminal open. Next time, just run `./start.sh`. The launcher runs the plugin companion on loopback and closes it when the second app exits. No sudo or T3 rebuild is needed.

**Installing with an agent?** Give it [these instructions](docs/agent-install.md). No agent is required to install or use plugins.

## Use your existing threads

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

## Installing other plugins

Paste a public GitHub repository URL or a direct HTTPS ZIP URL into **Settings → Plugins**. The repository needs a compatible manifest and entry file at its root. ZIP files can also have one enclosing directory. Installs use a new folder and never overwrite another plugin. For a local example, put the two files in `~/.t3/plugins/<id>/` and click **Refresh**.

The manager supports pricing and placeholder styling. [See the plugin contract](host/README.md) for the API, limits and examples. Plugins run in QuickJS. The host renders their output and checks the approved file hash. A changed package needs approval again. A matching hash doesn't establish who wrote the code. This is an early prototype, so stick to plugins you trust.

## Troubleshooting and removal

- **No prices** — Check that TurnCost says **Running**. Open a completed thread with usage data. Some providers and older threads don't supply it.
- **Pairing failed** — Check the original server's port and create a fresh link. Use the Host field for the full URL. You don't need LAN access.
- **Companion offline** — Quit the experimental app and run `./start.sh` again. If the frontend is incompatible, keep using the original window.
- **Remove a plugin** — Uninstall moves its folder to a hidden recovery directory under `~/.t3/plugins/`. Use **Disable all** to stop everything without moving files.
- **Remove the app** — Revoke the pairing, close the experimental app and remove its checkout. The checkout contains the separate profile and approvals. The shared plugin directory stays in place. Don't delete your original `~/.t3` folder.
