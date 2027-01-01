# Release checks

## Reproduction

From the repository root, run `npm ci --ignore-scripts`, `npm run typecheck`, `npm test -- --maxWorkers=1`, `bb plugin doctor .` and `bb plugin build`. The two browser tests are opt-in. Do not point them at a user profile. The test binary must be the verified DevBrowser 1.0.0-rc.4 executable.

```sh
export AB_TEST_BINARY=/absolute/path/to/dev-browser
export AB_TEST_TMP="$HOME"
xvfb-run -a npm test -- --maxWorkers=1
AB_REPEAT=100 npm test -- restart.test.ts --maxWorkers=1
```

The repeat test opens a fresh browser runtime 100 times, in sequence, sharing one temporary profile. Each cycle checks the lock while open and after closing. Allow up to 30 minutes. Use a short writable directory that your browser can access. Run on a machine with enough free memory for Chrome, Node and the worker.

## Local observations

On Linux x64 with Node 24, Chrome 159, BB 0.52 and SDK 0.6.255, 58 checks passed with the loopback integration enabled and the endurance test run separately. The visible login window used a synthetic local site. A second named profile and a disposable session stayed signed out. The first profile retained its state on reopening. The test intentionally dropped a local HTTP connection, expired the synthetic login and observed the guest page on recovery.

A separate sequence of 100 raw Chrome launches with a single test profile in a hidden home directory succeeded. Chrome reported namespace isolation and Seccomp-BPF. The full 100-session DevBrowser check passed in 267 seconds on a separate run. An initial DevBrowser trial timed out under memory pressure. Check memory as well as browser configuration when troubleshooting slow starts.

Simulated workers cover an offline machine, a failing worker and thread contention. Panel images use the actual component with sample data. The example workflow passes BB's static validation. These checks do not cover a reboot, a live identity provider, a production multi-host deployment, or a full workflow run.
