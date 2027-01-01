import {
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { acquireProfile } from "./profiles.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
async function root() {
  const p = await mkdtemp(join(tmpdir(), "active-profile-test-"));
  roots.push(p);
  return p;
}

test("profile data survives release and reopening; concurrent sessions fail", async () => {
  const dir = await root();
  const first = await acquireProfile(dir, "test-profile");
  await writeFile(join(first.path, "test-marker"), "synthetic state");
  try {
    expect((await stat(first.path)).mode & 0o777).toBe(0o700);
    await expect(acquireProfile(dir, "test-profile")).rejects.toThrow();
  } finally {
    await first.release();
  }
  const second = await acquireProfile(dir, "test-profile");
  try {
    expect(await readFile(join(second.path, "test-marker"), "utf8")).toBe(
      "synthetic state",
    );
  } finally {
    await second.release();
  }
});

test("rejects traversal and symlinked profile directories", async () => {
  const dir = await root();
  await expect(acquireProfile(dir, "../escape")).rejects.toThrow(
    "Invalid profile",
  );
  const normal = await acquireProfile(dir, "normal");
  await normal.release();
  await symlink(normal.path, join(dir, "profiles", "alias"));
  await expect(acquireProfile(dir, "alias")).rejects.toThrow("real directory");
});

test("quarantine requires confirmation and never replaces an existing profile", async () => {
  const { moveProfile, archives, listProfiles } = await import("./profiles.js");
  const dir = await root();
  const first = await acquireProfile(dir, "demo");
  await writeFile(join(first.path, "marker"), "unchanged");
  await expect(moveProfile(dir, "demo", "archive", "demo")).rejects.toThrow(
    "in use",
  );
  await first.release();
  await expect(moveProfile(dir, "demo", "archive", "other")).rejects.toThrow(
    "exact",
  );
  await moveProfile(dir, "demo", "archive", "demo");
  expect(await archives(dir)).toEqual(["demo"]);
  expect((await listProfiles(dir)).profiles).toEqual([]);
  await expect(acquireProfile(dir, "demo")).rejects.toThrow("Restore");
  await symlink(dir, first.path);
  await expect(moveProfile(dir, "demo", "restore", "demo")).rejects.toThrow(
    "occupied",
  );
  await rm(first.path);
  await moveProfile(dir, "demo", "restore", "demo");
  expect(await readFile(join(first.path, "marker"), "utf8")).toBe("unchanged");
  await expect(
    moveProfile(dir, "missing", "archive", "missing"),
  ).rejects.toThrow("Invalid source");
  for (const entry of ["SingletonSocket", "SingletonCookie"]) {
    await symlink("does-not-exist", join(first.path, entry));
    await expect(moveProfile(dir, "demo", "archive", "demo")).rejects.toThrow(
      "Chrome",
    );
    await rm(join(first.path, entry));
  }
  await symlink("does-not-exist", join(first.path, "SingletonLock"));
  await expect(moveProfile(dir, "demo", "archive", "demo")).rejects.toThrow(
    "Chrome",
  );
});
