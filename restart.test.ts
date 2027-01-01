import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { createRuntime } from "./runtime.js";
import { listProfiles } from "./profiles.js";

// Explicit opt-in. Exercises a fresh DevBrowser process for every open.
test.skipIf(!process.env.AB_TEST_BINARY || process.env.AB_REPEAT !== "100")(
  "100 consecutive sessions on one disposable named profile",
  async () => {
    const root = await mkdtemp(
      join(process.env.AB_TEST_TMP || tmpdir(), ".ab-repeat-"),
    );
    try {
      for (let n = 1; n <= 100; n++) {
        const session = await createRuntime({
          runtime: {
            binary: process.env.AB_TEST_BINARY!,
            version: "1.0.0-rc.4",
            source: "release",
          },
          tempDir: root,
          dataDir: root,
          signal: AbortSignal.timeout(60000),
          profile: "repeat",
        });
        try {
          expect((await listProfiles(root)).profiles[0].busy).toBe(true);
        } finally {
          await session.close();
        }
        expect((await listProfiles(root)).profiles[0].busy).toBe(false);
        if (n % 10 === 0) console.log("Closed sessions", n);
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
  1800000,
);
