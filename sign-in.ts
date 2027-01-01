// Run interactively as the BB host user when the daemon has no display.
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { startLogin } from "./login.js";

const [dir, name, ...extra] = process.argv.slice(2);
if (!dir || !isAbsolute(dir) || !name || extra.length || !process.stdin.isTTY)
  throw new Error(
    "From a private terminal run npm run sign-in -- /absolute/plugin/host-data profile-name",
  );
if (
  (await realpath(dir)) !== resolve(dir) ||
  (await stat(dir)).uid !== process.getuid?.()
)
  throw new Error("Choose the real plugin data directory owned by this user");
const controller = new AbortController();
const interrupt = () => controller.abort();
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);
try {
  const login = await startLogin(dir, name, controller.signal);
  controller.signal.addEventListener("abort", () => void login.close(), {
    once: true,
  });
  console.log(
    "Sign in directly in Chrome. Close the window to finish. Time limit: 15 minutes.",
  );
  await login.done;
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
