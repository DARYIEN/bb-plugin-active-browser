import { expect, test, vi } from "vitest";
import type { BbPluginApi, PluginRpcHandlers } from "@get-bb/plugin-sdk";
import plugin from "./server.js";
import type { rpcContract } from "./contracts.js";

test("inventory preserves offline and failed hosts, routes login only to the selected host", async () => {
  const hosts = [
    { id: "a", name: "Work", status: "connected" },
    { id: "b", name: "Work", status: "disconnected" },
    { id: "c", name: "Build", status: "connected" },
  ];
  const call = vi.fn(async (method, _, options) => {
    if (options.hostId !== "a") throw new Error("sensitive worker error");
    return method === "login"
      ? { expiresAt: 123 }
      : { display: true, profiles: [], truncated: false };
  });
  let handlers!: PluginRpcHandlers<typeof rpcContract>;
  let dispose!: () => Promise<void>;
  await plugin({
    sdk: { hosts: { list: async () => hosts } },
    hosts: {
      experimental_client: () => ({ call, experimental_onWorkerExit: vi.fn() }),
    },
    rpc: {
      register: (_: unknown, h: typeof handlers) => {
        handlers = h;
      },
    },
    onDispose: (fn: typeof dispose) => {
      dispose = fn;
    },
    storage: { kv: { list: async () => [] } },
    background: { service: vi.fn() },
    agents: { configure: vi.fn() },
    cli: { register: vi.fn() },
    events: { on: vi.fn() },
  } as unknown as BbPluginApi);
  try {
    expect(await handlers.profiles({})).toEqual([
      {
        hostId: "a",
        name: "Work",
        status: "online",
        display: true,
        profiles: [],
        truncated: false,
      },
      { hostId: "b", name: "Work", status: "offline" },
      { hostId: "c", name: "Build", status: "unavailable" },
    ]);
    expect(call).toHaveBeenCalledTimes(2);
    await expect(
      handlers.login({ hostId: "b", profile: "demo" }),
    ).rejects.toThrow("connected");
    expect(await handlers.login({ hostId: "a", profile: "demo" })).toEqual({
      hostId: "a",
      profile: "demo",
      expiresAt: 123,
    });
    expect(call).toHaveBeenLastCalledWith(
      "login",
      { profile: "demo" },
      expect.objectContaining({ hostId: "a" }),
    );
  } finally {
    await dispose();
  }
});

test("reservations, reminders, queue and cleanup stay scoped to the owning thread", async () => {
  let failClose = false;
  let beforeInventory: (() => void) | undefined;
  let manual = false;
  let failStorage = false;
  const callbacks = new Map<string, (input: unknown) => void>();
  const values = new Map<string, unknown>();
  const call = vi.fn(async (method) => {
    if (method === "login") {
      manual = true;
      return { expiresAt: Date.now() + 900000 };
    }
    if (method === "close" && failClose) throw new Error("offline");
    if (method === "open" && failStorage) throw new Error("launch failure");
    if (method === "profiles") beforeInventory?.();
    if (method === "profiles")
      return {
        display: true,
        profiles: [{ name: "demo", busy: manual }],
        truncated: false,
      };
    if (method === "prepare") return { status: "ready" };
    return null;
  });
  let handlers!: PluginRpcHandlers<typeof rpcContract>;
  let dispose!: () => Promise<void>;
  await plugin({
    sdk: {
      threads: { get: async () => ({}) },
      hosts: {
        list: async () => [{ id: "host", name: "Studio", status: "connected" }],
      },
    },
    hosts: {
      experimental_client: () => ({ call, experimental_onWorkerExit: vi.fn() }),
    },
    rpc: {
      register: (_: unknown, h: typeof handlers) => {
        handlers = h;
      },
    },
    onDispose: (fn: typeof dispose) => {
      dispose = fn;
    },
    storage: {
      kv: {
        list: async (prefix: string) =>
          [...values.keys()].filter((k) => k.startsWith(prefix)),
        get: async (k: string) => {
          if (failStorage) throw new Error("storage");
          return values.get(k);
        },
        set: async (k: string, v: unknown) => values.set(k, structuredClone(v)),
      },
    },
    background: { service: vi.fn() },
    agents: { configure: vi.fn() },
    cli: { register: vi.fn() },
    log: { warn: vi.fn() },
    events: {
      on: (name: string, fn: (input: unknown) => void) =>
        callbacks.set(name, fn),
    },
  } as unknown as BbPluginApi);
  const target = { hostId: "host", profile: "demo" };
  const selection = { backend: "local" as const, ...target };
  try {
    await handlers.reserve({ ...target, threadId: "first" });
    await expect(
      handlers.open({ selection, threadId: "second" }),
    ).rejects.toThrow("reserved");
    const a = await handlers.open({ selection, threadId: "first" });
    expect(a.profile).toBe("demo");
    await expect(
      handlers.close({ sessionId: a.id, threadId: "second" }),
    ).rejects.toThrow();
    await handlers.reminder({ ...target, threadId: "first", needed: true });
    const waiting = handlers.open({
      selection,
      threadId: "second",
      waitSeconds: 5,
    });
    await vi.waitFor(async () =>
      expect(await handlers.profiles({})).toMatchObject([
        { profiles: [{ owner: "first", needsLogin: true, waiting: 1 }] },
      ]),
    );
    await expect(
      handlers.move({ ...target, confirm: "demo", action: "archive" }),
    ).rejects.toThrow("busy");
    failClose = true;
    await expect(
      handlers.close({ sessionId: a.id, threadId: "first" }),
    ).rejects.toThrow("cleanup");
    await new Promise((resolve) => setTimeout(resolve, 220));
    expect(await handlers.profiles({})).toMatchObject([
      { profiles: [{ owner: "first", waiting: 1 }] },
    ]);
    failClose = false;
    await handlers.close({ sessionId: a.id, threadId: "first" });
    const b = await waiting;
    expect(b.threadId).toBe("second");
    await handlers.close({ sessionId: b.id, threadId: b.threadId });
    await handlers.move({ ...target, confirm: "demo", action: "archive" });
    const [machine] = await handlers.profiles({});
    if (machine.status !== "online") throw new Error("Missing host");
    expect(machine.profiles).toEqual([{ name: "demo", busy: false }]);
    expect(machine.recent?.[0].action).toEqual("archive");
    beforeInventory = () =>
      callbacks.get("thread.deleted")!({ thread: { id: "gone" } });
    await expect(
      handlers.reserve({ ...target, threadId: "gone" }),
    ).rejects.toThrow();
    beforeInventory = undefined;
    await handlers.login(target);
    expect(await handlers.profiles({})).toMatchObject([
      { profiles: [{ owner: "manual" }] },
    ]);
    manual = false;
    const c = await handlers.open({
      selection,
      threadId: "third",
      waitSeconds: 3,
    });
    await handlers.close({ sessionId: c.id, threadId: "third" });
    failStorage = true;
    await expect(
      handlers.open({ selection, threadId: "fourth" }),
    ).rejects.toThrow("launch failure");
    failStorage = false;
    const [after] = await handlers.profiles({});
    if (after.status !== "online") throw new Error("No worker");
    expect(after.recent?.some((e) => e.action === "ready")).toBe(false);
  } finally {
    await dispose();
  }
});
