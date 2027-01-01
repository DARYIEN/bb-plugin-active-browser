import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterEach, expect, test, vi } from "vitest";
import { acquireProfile, listProfiles } from "./profiles.js";
import { createHostEntry } from "./host.js";
import { rpcContract } from "./contracts.js";
import { startLogin } from "./login.js";

const roots: string[] = [];
async function root() {
  const dir = await mkdtemp(join(tmpdir(), "ab-inventory-"));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

test("inventory is host-local, bounded, and excludes links, locks, contents and invalid names", async () => {
  const dir = await root();
  expect(await listProfiles(dir)).toEqual({ profiles: [], truncated: false });
  const lock = await acquireProfile(dir, "a");
  try {
    await writeFile(join(lock.path, "private"), "never shown");
    await symlink(lock.path, join(dir, "profiles", "alias"));
    await mkdir(join(dir, "profiles", "INVALID"));
    expect(await listProfiles(dir)).toEqual({
      profiles: [{ name: "a", busy: true }],
      truncated: false,
    });
    expect((await listProfiles(await root())).profiles).toEqual([]);
  } finally {
    await lock.release();
  }
  for (let i = 0; i < 100; i++) await mkdir(join(dir, "profiles", "b" + i));
  const result = await listProfiles(dir);
  expect(result.profiles[0]).toEqual({ name: "a", busy: false });
  expect(result.truncated).toBe(true);
  expect(result.profiles).toHaveLength(100);
});
test("rejects links at inventory root and arbitrary login inputs", async () => {
  const dir = await root();
  await symlink(await root(), join(dir, "profiles"));
  await expect(listProfiles(dir)).rejects.toThrow("directory");
  for (const profile of ["../dir", "--flag", "", "a".repeat(64)])
    expect(
      rpcContract.login.input.safeParse({ hostId: "host", profile }).success,
    ).toBe(false);
  expect(
    rpcContract.login.input.safeParse({
      hostId: "host",
      profile: "ok",
      url: "https://example.org",
    }).success,
  ).toBe(false);
});

test.runIf(process.platform === "linux")(
  "no display means no login and no saved profile",
  async () => {
    vi.stubEnv("DISPLAY", "");
    vi.stubEnv("WAYLAND_DISPLAY", "");
    const dir = await root();
    await expect(
      startLogin(dir, "demo", new AbortController().signal),
    ).rejects.toThrow("No desktop");
    expect((await listProfiles(dir)).profiles).toEqual([]);
  },
);

test("manual window retains worker, blocks automation and never starts DevBrowser or debugging", async () => {
  vi.stubEnv("DISPLAY", ":991");
  const dir = await root();
  await mkdir(join(dir, "runtime"));
  await writeFile(
    join(dir, "runtime", "chrome"),
    `#!/bin/sh
[ "$DISPLAY" = :991 ] || exit 1
case "$*" in *--no-sandbox*|*--remote-debugging*|*--headless*) exit 1;; esac
exec sleep 20
`,
    { mode: 0o700 },
  );
  const factory = vi.fn();
  const resolver = vi.fn();
  const harness = experimental_createHostEntryHarness(
    createHostEntry(factory, resolver),
    {
      experimental_paths: { dataDir: dir, tempDir: dir },
    },
  );
  try {
    const { expiresAt } = await harness.experimental_call("login", {
      profile: "demo",
    });
    expect(expiresAt).toBeGreaterThan(Date.now());
    expect(harness.experimental_getRetainedWorkerLeaseCount()).toBe(1);
    expect((await harness.experimental_call("profiles", {})).profiles).toEqual([
      { name: "demo", busy: true },
    ]);
    await expect(acquireProfile(dir, "demo")).rejects.toThrow("in use");
    await expect(
      harness.experimental_call("login", { profile: "demo" }),
    ).rejects.toThrow("in use");
    expect(factory).not.toHaveBeenCalled();
    expect(resolver).not.toHaveBeenCalled();
  } finally {
    await harness.experimental_dispose();
  }
  expect(harness.experimental_getRetainedWorkerLeaseCount()).toBe(0);
  expect((await listProfiles(dir)).profiles).toEqual([
    { name: "demo", busy: false },
  ]);
});

test("worker disposal waits for a manual window still starting", async () => {
  vi.stubEnv("DISPLAY", ":991");
  const dir = await root();
  await mkdir(join(dir, "runtime"));
  await writeFile(
    join(dir, "runtime", "chrome"),
    "#!/bin/sh\nexec sleep 20\n",
    { mode: 0o700 },
  );
  const harness = experimental_createHostEntryHarness(createHostEntry(), {
    experimental_paths: { dataDir: dir, tempDir: dir },
  });
  const result = harness
    .experimental_call("login", { profile: "demo" })
    .catch(() => null);
  try {
    await vi.waitFor(async () =>
      expect((await listProfiles(dir)).profiles[0]?.busy).toBe(true),
    );
  } finally {
    await harness.experimental_dispose();
  }
  const busy = (await listProfiles(dir)).profiles[0]?.busy;
  await result;
  expect(busy).toBe(false);
});
