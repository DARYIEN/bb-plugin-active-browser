# Roadmap

## Release candidate

Test a manual sign-in followed by a headless task, concurrent requests, archival and recovery on disposable Linux profiles. Collect reproducible reports before claiming support on another OS.

## Next experiments

- Restore access after a host reboot and verify recovery after network interruptions.
- Test macOS under a signed-in desktop user. Treat Windows as unsupported until process supervision is ported and tested.
- Let users opt into reminders from a workflow after its own signed-out check. Never infer authentication from lock state.
- Explore queue cancellation controls and aggregated local usage counts without collecting browsing history.
