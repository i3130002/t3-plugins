# Install T3 Plugins for me

Use my installed T3 Code. Preserve my desktop environment and T3 home. Never use sudo, change desktop settings, select a frontend, create a pairing link or enable plugins on my behalf.

1. Confirm Stable or Nightly if unclear. Check for Linux, macOS or Windows, x64 or ARM64, Git, Node.js 22+ and npm. URL downloads additionally need Python 3.10+. Use a fresh checkout of `https://github.com/i3130002/t3-plugins.git` or the checkout I provided.
2. Review the launcher. Run `node desktop.mjs install stable` or `node desktop.mjs install nightly` inside the checkout. For a nonstandard location, append the quoted absolute path to the desktop executable, macOS `.app` or Linux `.AppImage`.
3. Run `node --test host/desktop.test.mjs`. Have me quit T3 completely before switching. Never stop a running desktop or service for me.
4. Open **T3 Plugins** or run `node desktop.mjs` and keep the launcher running. Give me the printed directory for **View → Use Custom Frontend…**. Trusting this checkout gives its UI desktop permissions and replaces a previous frontend selection. Leave approval to me.
5. Verify **Settings → Plugins** appears after approval. Report the channel, checks and any fallback to the original UI. Never share profile contents, private screenshots, pairing codes or credentials.
