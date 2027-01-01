# Active Browser

Use the same Chrome profile for a manual sign-in and a later background task on a BB machine. In Settings, open Active Browser to see which machines are connected and which profiles are in use.

1. Choose a machine with a private desktop and select **New profile** or **Sign in**.
2. Navigate to the site in the Chrome window on that machine. Sign in, then close the window.
3. Refresh the list. Ask your agent to use the same machine and profile for the task.

For a fresh browser, leave out the profile name.

## Before you install

Use only with trusted users, plugins, and agents. A signed-in profile gives subsequent tasks access to those accounts. Names and lock status are visible across your BB installation. This plugin does not synchronize profiles, stream the login window or verify account status.

Tested on Linux. Requires a sandbox-capable Chrome or Chromium and a display for the manual step. Background tasks run without a display. The first automated launch downloads the pinned DevBrowser runtime. See the README for the terminal helper and the scope of the tests.

Based on BB Browser Automation. Installs alongside the original plugin.

## When two tasks need the same profile

Check the owner and queue length in Settings. Add `--wait 20` to a named launch to wait for another task. A thread can reserve its next launch for five minutes. Tasks can flag profiles that need attention with the reminder command.

Archive a closed profile to take it out of use. Restore it on the same host when needed. Both steps require typing the profile name. Archiving retains signed-in data.
