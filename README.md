![Active Browser for BB](docs/banner.svg)

# Active Browser

Open a private Chrome window on a BB machine, sign in yourself and close it. A later background task can reuse the same profile on that machine. Other named profiles and temporary sessions stay separate.

[![Plugin checks](https://github.com/DARYIEN/bb-plugin-active-browser/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/DARYIEN/bb-plugin-active-browser/actions/workflows/check.yml)

## Install from [BB Marketplace](https://getbb.app/marketplace/active-browser)

Use BB 0.52 or later on a trusted, single-owner Linux host with sandboxed Chrome or Chromium. Manual sign-in requires a private desktop on that host.

```sh
bb plugin install active-browser
```

Check the author and source before confirming. Open **Settings > Active Browser** to [sign in and reuse a profile](#sign-in-and-reuse-a-profile). A site can still ask you to sign in again.

[Watch the 48-second walkthrough](docs/demo.mp4) · [Test report](docs/TESTING.md) · [Workflow example](docs/WORKFLOWS.md) · [Roadmap](docs/ROADMAP.md)

![BB settings with example machine and profile names](screenshots/machines.png)

| Choose | When |
| --- | --- |
| Bundled BB Browser Automation | You need a temporary session or a tab in an existing BB desktop window. |
| Active Browser with a profile | You want to sign in on one machine and open that profile again in later local headless sessions. |
| Active Browser without a profile | You want a fresh browser without retaining the task profile. |

Scope is a trusted, single-owner Linux installation. Other BB callers and processes running as your user may have access to the same signed-in sites. Read [Security](SECURITY.md) before signing in.


Temporary sessions and the 30-minute idle / 8-hour maximum control lease remain unchanged.
The host retains a named profile when the control session closes or expires.

## Provenance

Derived from `get-bb/bb`, `plugins/browser-automation`, upstream commit
`d316e53c50a1179f437d80c488fb3ee73b1e4112` (MIT, included LICENSE).
The pinned DevBrowser runtime retains its separate DEVBROWSER-LICENSE.
This separate plugin ID and CLI do not replace or patch bundled Browser Automation.
The settings panel lists profiles. Screenshots are available through the CLI.
There is no inline preview renderer. It uses the same BB host runtime and enrolled-host routing.

## Environment and checks

Development requires Node.js 22+, npm, BB >=0.52 and Plugin SDK 0.6.255.
The settings panel uses React 19 provided by BB. Tests run with Vitest.
Runtime: an enrolled Linux host with Chrome/Chromium available to BB, npm/network
for the first verified DevBrowser runtime installation. Runtime binaries and the
profile remain on the selected host, not in this checkout.

```
npm ci --ignore-scripts
npm run typecheck
npm test -- --maxWorkers=1
bb plugin build
```

Install from a stable, reviewed source directory with `bb plugin install <absolute-path>`.
Do not install development worktrees or edit installed bundles. The plugin
does not replace the bundled Browser Automation plugin.

## Sign in and reuse a profile

Open **Settings > Active Browser**. Select **New profile** or **Sign in** on a
machine with a private graphical desktop. The window opens **on that machine**.
Enter the site address yourself in the blank Chrome tab. Close the window after
signing in and refresh the panel. Manual windows expire after 15 minutes. Up to
three may be open per worker. They have no automation session, debug port,
screenshots, or preview. A site may still require a new login.

Equivalent commands from a BB thread:

```sh
bb active-browser profiles --json
bb active-browser login --machine studio --profile work --json
# After the owner closes Chrome, refresh and check the lock.
bb active-browser profiles --machine studio --json
bb active-browser open --backend local --headless --machine studio --profile work --json
bb active-browser run <session-id> --script 'const p = await browser.getPage("main"); await p.goto("https://example.org")' --json
bb active-browser close <session-id> --json
```

Use a machine ID if names collide. Listing queries up to 64 machines, returning
the first 100 names per machine and a truncation flag. An unavailable worker
or an offline machine is distinct from an empty list. Available means no live
plugin lock was detected. It says nothing about account status or browser health.
Omit `--profile` for a disposable browser. Named profiles only work with the
local backend. Use 1 to 63 lowercase ASCII letters, digits or hyphens, starting
with a letter or digit.

### Worker without a display

The plugin does not stream credentials or provide remote desktop access.
From a private graphical terminal on the selected host, as the same OS user,
run the following in a trusted source checkout after the development install.
Use the actual absolute BB host data directory for this plugin. A different
directory creates unrelated profiles. Use a private display, never a shared
screen or a terminal controlled by an agent.

```sh
npm run sign-in -- /absolute/path/to/plugins/active-browser/host-data work
```

A host with no graphical access can run background sessions but cannot perform
the manual step until a private display is available. Do not copy a profile.

### Security and compatibility

Use this plugin only on trusted, single-owner BB installations. Access to BB
and host files can imply access to signed-in sites. Profile names and lock
states are visible to other callers. Use neutral names. A lock prevents
concurrent use by this plugin, not access by hostile software or other tools.

Both modes require Chrome sandbox support. Check the browser installation and
OS policy before upgrading. An incompatible binary will fail to launch. Use a
system-supported browser with access to the plugin data directory. On Linux, an unpacked Google Chrome symlink of the form `runtime/google-<version>/opt/google/chrome/chrome` is superseded by `/opt/google/chrome/chrome` when available. Other explicit runtime overrides take priority. Snap may
restrict hidden directories. Never disable the sandbox to resolve startup errors.

## Coordinate tasks

Run the following commands in the same BB thread. The reservation is optional and covers one launch attempt within five minutes. It does not grant another user permission. Only reserve an existing available profile.

```sh
bb active-browser reserve --machine studio --profile work --json
bb active-browser open --backend local --headless --machine studio --profile work --wait 20 --json
bb active-browser list --json
bb active-browser close <session-id> --json
```

By default a second launch fails fast. With `--wait 1` through `--wait 60`, up to 16 callers can wait in order for cooperating agent sessions on this server. The host lock still rules. The server also tracks manual windows it launched until the host lock clears. A separately launched window or another worker may still reject the launch. If a close request fails, the server holds the queue and retries cleanup after 15 seconds. The panel shows the owning thread, waiting count, and any reservation after refresh.

If a task sees the site's sign-in screen, stop the task and flag the profile with `bb active-browser reminder --machine studio --profile work`. The reminder appears on refresh. Clear it with `--clear` after verification. There is no background inspection of sites. The panel reports missing browsers and Linux root workers. An executable alone cannot confirm sandbox or display access.

![Profile queue using sample data](screenshots/queue.png)

**Archive** removes a closed profile from the active list after you type its exact name. **Restore** reverses the move. Both operations take the same exclusive lock. Archive and restore require Linux with GNU coreutils 9.4 or newer and /usr/bin/mv supporting `--no-copy`. Use a local filesystem with no-replace rename support. The data remains on the host under `quarantine/<name>`. No purge runs. The panel lists the first 100 archived names. Chrome singleton locks block a move, including a stale lock after a crash. Never remove lock files manually.

Recent activity shows up to ten entries per machine from a global in-memory history of 100 events. These contain timestamps, host and profile identifiers, actions and optional thread IDs. Do not use identifying names. Reservations, reminders, queues and recent activity reset with the plugin server. Session records are stored separately by BB.

## Lifecycle and isolation

Profiles live at `<plugin host dataDir>/profiles/<name>`, directories mode 0700.
They contain authentication material managed by Chrome. Never export, inspect,
commit or copy their contents between hosts. Log in normally on the target host.
Do not delete the plugin or its data if its profiles must survive.

A proper-lockfile heartbeat serializes access across host workers; a crashed lock
can be reclaimed after 60 seconds. Chrome's own singleton additionally prevents
concurrent browser instances. Loss of the heartbeat lock closes the runtime.
Before normal close/expiry the runtime requests Chrome Browser.close and waits up to
5 seconds for browser exit so authentication state can be written. The process
supervisor remains the bounded fallback on an unresponsive browser.
The session process/sockets/snapshots remain temporary and are cleaned up normally.
The profile is preserved on normal close, expiration, and startup failure; after a
host restart create a new control session. The browser can still require a new login.

## Browser integration test

Use an isolated Linux display, Chromium, Xvfb, xauth and the verified
DevBrowser 1.0.0-rc.4 binary. The test only uses a loopback fixture and
temporary directories. Set `AB_TEST_TMP` to a short, writable, browser-accessible
parent when the browser cannot access the system temporary directory.

```sh
AB_TEST_BINARY=/absolute/path/to/dev-browser xvfb-run -a npm test -- --maxWorkers=1
```

Without that variable the integration test is skipped. It checks a synthetic
sign-in across a visible window, two headless launches, a second named profile
and a disposable session. It does not verify a real account or an OS reboot.

## Rollback

Close task sessions and login windows. Disable the plugin or reinstall a
previous reviewed release from a stable directory under the same plugin ID.
Keep host data intact. Check sandbox compatibility before using an older build.

See [Contributing](CONTRIBUTING.md) for the development workflow and [Changelog](CHANGELOG.md) for release notes.
