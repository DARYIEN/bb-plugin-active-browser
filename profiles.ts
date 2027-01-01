import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";
import { chmod, lstat, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import lockfile from "proper-lockfile";

const validName = /^[a-z0-9][a-z0-9-]{0,62}$/;
const lockOptions = { realpath: false, stale: 60_000 };

export async function listProfiles(dataDir: string) {
  const root = join(dataDir, "profiles");
  const info = await lstat(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return { profiles: [], truncated: false };
  if (!info.isDirectory()) throw new Error("Invalid profiles directory");
  const names = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && validName.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const profiles = await Promise.all(
    names.slice(0, 100).map(async (name) => ({
      name,
      busy: await lockfile.check(join(root, name), lockOptions),
    })),
  );
  return { profiles, truncated: names.length > profiles.length };
}

async function directory(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory())
    throw new Error("Profile path must be a real directory");
  await chmod(dir, 0o700);
}

async function claim(dataDir: string, name: string) {
  if (!validName.test(name)) throw new Error("Invalid profile name");
  const root = join(dataDir, "profiles");
  const path = join(root, name);
  await directory(root);
  let compromised: ((error: Error) => void) | undefined;
  const release = await lockfile
    .lock(path, {
      ...lockOptions,
      retries: 0,
      update: 10_000,
      onCompromised(error) {
        compromised?.(error);
      },
    })
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ELOCKED")
        throw new Error(
          "Profile in use. Close the other window or session first.",
        );
      throw error;
    });
  return {
    path,
    release,
    onCompromised(fn: (error: Error) => void) {
      compromised = fn;
    },
  };
}

async function exists(path: string) {
  try {
    return await lstat(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

export async function acquireProfile(dataDir: string, name: string) {
  const lock = await claim(dataDir, name);
  try {
    if (await exists(join(dataDir, "quarantine", name)))
      throw new Error("Restore the archived profile before using this name");
    await directory(lock.path);
    return lock;
  } catch (e) {
    await lock.release();
    throw e;
  }
}

export async function archives(dataDir: string) {
  const root = join(dataDir, "quarantine");
  const info = await exists(root);
  if (!info) return [];
  if (!info.isDirectory()) throw new Error("Invalid archive");
  return (await readdir(root, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && validName.test(e.name))
    .map((e) => e.name)
    .sort()
    .slice(0, 100);
}

export async function moveProfile(
  dataDir: string,
  name: string,
  action: "archive" | "restore",
  confirm: string,
) {
  if (name !== confirm) throw new Error("Type the exact profile name");
  const lock = await claim(dataDir, name);
  try {
    const root = join(dataDir, "quarantine");
    await directory(root);
    const archived = join(root, name);
    const [from, to] =
      action === "archive" ? [lock.path, archived] : [archived, lock.path];
    if (!(await exists(from))?.isDirectory() || (await exists(to)))
      throw new Error("Invalid source or occupied destination");
    for (const entry of [
      "SingletonLock",
      "SingletonSocket",
      "SingletonCookie",
    ]) {
      if (await exists(join(from, entry)))
        throw new Error("Chrome may still be open");
    }
    // Node rename can overwrite an empty destination directory. Require
    // same-filesystem no-clobber semantics, including against external writers.
    const unavailable =
      "Archive requires GNU mv with --no-copy and a local filesystem";
    if (process.platform !== "linux") throw new Error(unavailable);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        "/usr/bin/mv",
        ["--no-copy", "--no-clobber", "--no-target-directory", "--", from, to],
        { stdio: "ignore", env: { LC_ALL: "C" } },
      );
      child.once("error", () => reject(new Error(unavailable)));
      child.once("close", (code) =>
        code === 0 ? resolve() : reject(new Error(unavailable)),
      );
    });
    if ((await exists(from)) || !(await exists(to))?.isDirectory())
      throw new Error("Profile could not be moved without overwriting data");
  } finally {
    await lock.release();
  }
}
