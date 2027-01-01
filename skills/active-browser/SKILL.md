---
name: active-browser
description: List machine-local Chrome profiles, arrange manual sign-in and run BB browser tasks with a named profile.
---

Use `bb active-browser profiles --json` to see machines and profile locks. Filter with
`--machine <host-id>`. A free lock does not prove a site is signed in. If the machine
is unavailable, do not switch to a different machine or identity.

When the owner expects a sign-in window on their private desktop, use
`bb active-browser login --machine <host-id> --profile work --json`. The owner
chooses the site, signs in directly and closes Chrome. Never observe or automate
the manual step. Wait for confirmation and check the lock again. If the worker
has no display, see the host-side sign-in helper in the README.

Run `bb active-browser open --backend local --headless --machine <host-id> --profile work --json`.
Keep the session ID. Use `run`, `pages`, `screenshot`, `preview`, `stop` and `close`
with that ID. See `--help` for current flags. There is no inline preview renderer.
Take a fresh snapshot before a ref-based action. Verify the site and account
through the page before acting. Never read or copy browser storage, cookies or
tokens. Do not retain screenshots containing personal information.

Close the task session when finished. Omitting `--profile` creates a disposable
session. After expiry or restart, open a new session on the same host. A stale
lock may take 60 seconds to expire. Never remove locks manually.

Use `list --json` in the owning thread to find its sessions. Close only your
own session. For an available existing profile, `reserve --machine <host-id>
--profile work` holds the next launch for this thread for five minutes.
Add `--wait 20` to a named open to queue behind another agent. Never retry
blindly on a busy manual window or an unknown outcome.

If the site asks for sign-in, stop and set `reminder --machine <host-id>
--profile work`. The owner sees it on refresh. After verifying the intended
account in a new session, use the same command with `--clear`.
Archive and restore are owner actions in Settings. Archive retains data.
