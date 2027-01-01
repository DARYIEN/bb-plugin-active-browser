# Contributing

Start with the setup and checks in README. Use Node 22 or 24, the locked dependencies and the pinned BB SDK.

- Update the strict schemas in `contracts.ts` before changing the CLI, server or host.
- Keep thread ownership checks in the server and keep profile files on the host. A machine name can be ambiguous. Use its ID when in doubt.
- Pair a change with a regression test. Cover failure, cancellation and cleanup. Use only disposable test directories. Include the browser integration result or say why you skipped it.
- Run the type check, serial tests and BB build. For a panel change, check narrow and wide layouts in light and dark themes. Use invented data in screenshots.
- Describe the user-visible change, security implications and rollback in the pull request. Preserve both license files.

Report sensitive bugs using SECURITY.md. Do not include production data, debugging endpoints or full logs.

## Continuous integration

The [GitHub Actions template](docs/check.yml) runs a clean install, type checking and the default suite on Node 22 and 24. It is inactive until a maintainer with workflow write permission places it at `.github/workflows/check.yml`. Browser integration and endurance checks are separate local runs.
