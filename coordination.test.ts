import { expect, test, vi } from "vitest";
import { Coordinator, profileKey } from "./coordination.js";

test("bounded FIFO, independent machines, cleanup and cancellation", async () => {
  const c = new Coordinator();
  const key = profileKey("one", "demo");
  const abort = new AbortController();
  const signal = new AbortController().signal;
  const close = await c.enter(key, "first", signal);
  const remote = await c.enter(profileKey("two", "demo"), "other", signal);
  const cancel = c.enter(key, "cancel", abort.signal, 10);
  const next = c.enter(key, "next", signal, 10);
  const last = c.enter(key, "last", signal, 10);
  await expect(c.enter(key, "skip", signal)).rejects.toThrow("busy");
  expect(c.describe(key)).toEqual({ owner: "first", waiting: 3 });
  abort.abort();
  await expect(cancel).rejects.toThrow();
  close();
  const release = await next;
  close();
  expect(c.describe(key)).toEqual({ owner: "next", waiting: 1 });
  release();
  (await last)();
  remote();
  expect(c.describe(key)).toEqual({});
});
test("reservation applies once and expires or clears with the thread", async () => {
  const c = new Coordinator();
  const signal = new AbortController().signal;
  const until = c.reserve("key", "owner");
  await expect(c.enter("key", "other", signal)).rejects.toThrow("reserved");
  expect(() => c.reserve("key", "other")).toThrow();
  (await c.enter("key", "owner", signal))();
  (await c.enter("key", "other", signal))();
  c.reserve("key", "one");
  c.forget("one");
  c.reserve("key", "two");
  const time = vi.spyOn(Date, "now").mockReturnValue(until + 10000);
  try {
    c.sweep();
    expect(c.describe("key")).toEqual({});
  } finally {
    time.mockRestore();
  }
});
test("reminders are explicit and history is host-scoped and bounded", () => {
  const c = new Coordinator();
  c.notice("p", true);
  expect(c.describe("p").needsLogin).toBe(true);
  c.notice("p", false);
  expect(c.describe("p")).toEqual({});
  for (let i = 0; i < 101; i++) c.record("a", "demo", "opened", "thread");
  expect(c.history("b")).toEqual([]);
  expect(c.history("a")).toHaveLength(10);
});
