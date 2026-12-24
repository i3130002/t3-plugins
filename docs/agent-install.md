# Install T3 Plugins for me

Keep my existing T3 instance running. Use a separate checkout and the same desktop user. Never use sudo, edit my original T3 settings or enable a plugin for me.

1. Check for Linux x86-64, an X11 or XWayland desktop, Node.js 22+, npm, Python 3.10+, Git, curl, dpkg-deb, sha256sum and flock. Report missing prerequisites before making system changes.
2. Clone `https://github.com/i3130002/t3-plugins.git` into a fresh directory, or use the checkout I provided. Review the scripts before running them.
3. Run `./install.sh` from the checkout. It writes the desktop and frontend inside the checkout and installs missing examples in `~/.t3/plugins/`. Stop if checksum verification fails. Don't substitute another Nightly.
4. Run `node --test host/registry.test.mjs`. Launch `./start.sh` in a terminal that stays open. Verify the experimental window has **Settings → Plugins** and the examples are off on a fresh profile.
5. Leave the experimental profile's local environment off. Point me to [the pairing instructions](../README.md#use-your-existing-threads) so I can enter my one-time link privately. Never put pairing links, authentication data, profile contents or private screenshots in chat, logs or Git.

Report the checkout location, what passed and any remaining setup. Leave both windows open.
