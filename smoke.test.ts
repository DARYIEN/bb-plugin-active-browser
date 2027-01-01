import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { startLogin } from "./login.js";
import { findChrome, createRuntime } from "./runtime.js";
import { listProfiles, moveProfile } from "./profiles.js";
import { setTimeout as wait } from "node:timers/promises";

// A loopback-only fake site sets a harmless marker in the visible window.
// Only the page's public response is asserted. No credentials or real profile.
test.skipIf(!process.env.AB_TEST_BINARY)(
  "manual sign-in to sandboxed headless restart",
  async () => {
    const root = await mkdtemp(
      join(process.env.AB_TEST_TMP || tmpdir(), "ab-smoke-"),
    );
    const server = createServer((req, res) => {
      if (req.url === "/lost") {
        req.socket.destroy();
        return;
      }
      if (req.url === "/expire")
        res.setHeader("Set-Cookie", "demo=; HttpOnly; Max-Age=0; SameSite=Lax");
      if (req.url === "/start")
        res.setHeader(
          "Set-Cookie",
          "demo=yes; HttpOnly; Max-Age=600; SameSite=Lax",
        );
      res.end(req.headers.cookie === "demo=yes" ? "Welcome" : "Guest");
    });
    const ready = once(server.listen(0, "127.0.0.1"), "listening");
    try {
      await ready;
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing port");
      const site = "http://127.0.0.1:" + address.port;
      const chrome = await findChrome(root);
      await mkdir(join(root, "runtime"));
      // Only the test wrapper redirects the blank manual tab to the fixture.
      await writeFile(
        join(root, "runtime", "chrome"),
        `#!/bin/bash
export AB_CHROME='${chrome.replaceAll("'", "'\\''")}'
args=("$@")
if [[ "$1" != "--headless=new" ]]; then args[-1]="${site}/start"; fi
exec "$AB_CHROME" "\${args[@]}"
`,
        { mode: 0o700 },
      );
      const signal = AbortSignal.timeout(110000);
      const visited = once(server, "request", {
        signal: AbortSignal.timeout(30000),
      });
      visited.catch(() => {});
      const login = await startLogin(root, "one", signal);
      try {
        expect((await listProfiles(root)).profiles[0].busy).toBe(true);
        await visited;
        await wait(2400);
      } finally {
        await login.close();
        await login.done;
      }
      for (const [index, profile] of [
        "one",
        "two",
        undefined,
        "one",
      ].entries()) {
        const session = await createRuntime({
          runtime: {
            binary: process.env.AB_TEST_BINARY!,
            version: "1.0.0-rc.4",
            source: "release",
          },
          tempDir: root,
          dataDir: root,
          signal,
          profile,
        });
        try {
          const response = await session.run(
            'const page = await browser.getPage("main"); await page.goto("' +
              site +
              '/check"); await page.evaluate(() => document.body.innerText)',
            15000,
            signal,
          );
          expect(response.text).toContain(
            profile === "one" ? "Welcome" : "Guest",
          );
          if (index === 3) {
            const after = await session.run(
              `const page = await browser.getPage("main");
              let lost=false;
              try {await page.goto("${site}/lost")} catch {lost=true}
              await page.goto("${site}/expire");
              await page.goto("${site}/check");
              const status=await page.evaluate(()=>document.body.innerText);
              (lost ? "Recovered " : "Unexpected ") + status`,
              15000,
              signal,
            );
            expect(after.text).toContain("Recovered Guest");
          }
        } finally {
          await session.close();
        }
      }
      await moveProfile(root, "one", "archive", "one");
      expect((await listProfiles(root)).profiles.map((p) => p.name)).toEqual([
        "two",
      ]);
      await moveProfile(root, "one", "restore", "one");
      expect((await listProfiles(root)).profiles.map((p) => p.name)).toEqual([
        "one",
        "two",
      ]);
    } finally {
      server.close();
      await rm(root, { force: true, recursive: true });
    }
  },
  130000,
);
