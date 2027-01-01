import { setTimeout as delay } from "node:timers/promises";
import { acquireProfile } from "./profiles.js";
import { supervise } from "./process.js";
import { findChrome, runtimeEnvironment } from "./runtime.js";

export function hasDisplay() {
  return (
    process.platform === "darwin" ||
    (process.platform === "linux" &&
      Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY))
  );
}

// Never attach DevBrowser, a debug socket, a preview, or an agent session.
// The owner navigates from a blank tab. No URLs or credentials cross RPC.
export async function startLogin(
  dataDir: string,
  profile: string,
  signal: AbortSignal,
) {
  if (!hasDisplay())
    throw new Error(
      "No desktop for this worker. Use the host login helper with a private display.",
    );
  signal.throwIfAborted();
  const chrome = await findChrome(dataDir);
  const lock = await acquireProfile(dataDir, profile);
  let child;
  try {
    signal.throwIfAborted();
    const env = runtimeEnvironment(lock.path);
    delete env.DEV_BROWSER_SOCKET;
    delete env.DEV_BROWSER_HOME;
    for (const key of ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    child = supervise(
      chrome,
      [
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-mode",
        "--user-data-dir=" + lock.path,
        "about:blank",
      ],
      env,
      "window",
    );
  } catch (error) {
    await lock.release();
    throw error;
  }
  const expiresAt = Date.now() + 15 * 60_000;
  const close = () => child.close();
  lock.onCompromised(() => {
    void close();
  });
  const timer = setTimeout(close, expiresAt - Date.now());
  timer.unref();
  const done = child.completion.then(async () => {
    clearTimeout(timer);
    await lock.release().catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ERELEASED") throw error;
    });
  });
  try {
    await Promise.race([done, delay(1200, undefined, { signal })]);
    signal.throwIfAborted();
    if (!child.alive())
      throw new Error(
        "Chrome exited. Check display access, profile ownership and sandbox support.",
      );
    return { expiresAt, done, close };
  } catch (error) {
    await close();
    await done;
    throw error;
  }
}
