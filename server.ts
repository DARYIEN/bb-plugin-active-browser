import { Coordinator, profileKey } from "./coordination.js";
import { experimental_resolveHostPath as resolveHostPath } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import type {
  BbPluginApi,
  PluginCliContext,
  PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  hostContract,
  rpcContract,
  sessionSchema,
  type PreviewOutput,
  type RunOutput,
  type Session,
} from "./contracts.js";
import {
  browserCliFailure,
  createBrowserAutomationCli,
  type BrowserCliMethod,
  type BrowserCliRequest,
} from "./cli.js";

const desktopSchema = z
  .object({
    hostId: z.string(),
    instanceId: z.string(),
    generation: z.string(),
    threadId: z.string(),
    leaseId: z.string(),
    tabId: z.string(),
    owned: z.boolean(),
    leasedTabIds: z.array(z.string()),
  })
  .strict();
const recordSchema = z
  .object({
    session: sessionSchema,
    desktop: desktopSchema.nullable(),
    lastUsed: z.number(),
    cleanupPending: z.boolean(),
  })
  .strict();
type RecordEntry = z.infer<typeof recordSchema>;
type DesktopTarget = z.infer<typeof desktopSchema>;
const idleTimeoutMs = 30 * 60_000;
const maxLifetimeMs = 8 * 60 * 60_000;
const hardDeadline = (session: Session) =>
  session.backend === "desktop"
    ? Math.min(session.expiresAt, session.createdAt + maxLifetimeMs)
    : session.createdAt + maxLifetimeMs;
const previewWaitMs = 5_000;
const runCallGraceMs = 10_000;
const keyFor = (threadId: string, sessionId: string) =>
  `sessions/${encodeURIComponent(threadId)}/${sessionId}`;

export default async function browserAutomationPlugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const desktop = bb.sdk.experimental_desktopBrowsers;
  const coordinator = new Coordinator();
  const retries = new Map<string, { record: RecordEntry; after: number }>();
  const manual = new Map<
    string,
    {
      hostId: string;
      profile: string;
      leave: () => void;
      expiresAt: number;
      checking: boolean;
    }
  >();
  const holds = new Map<string, () => void>();
  function release(session: Session) {
    retries.delete(session.id);
    const leave = holds.get(session.id);
    if (!leave) return;
    leave();
    holds.delete(session.id);
    coordinator.record(
      session.hostId,
      session.profile!,
      session.state,
      session.threadId,
    );
  }
  const active = new Map<string, RecordEntry>();
  const busy = new Map<string, number>();
  const pending = new Set<Promise<void>>();
  const cleanup = new Map<
    string,
    { state: "stopped" | "closed"; work: Promise<Session> }
  >();
  const opening = new Map<string, AbortController>();
  const subscriptions = new Map<string, { dispose(): void }>();
  const lifecycle = new AbortController();
  const threadLifecycles = new Map<string, AbortController>();
  const save = (record: RecordEntry) =>
    bb.storage.kv.set(
      keyFor(record.session.threadId, record.session.id),
      record,
    );
  function trackLeasedTabs(
    target: DesktopTarget,
    tabs: Array<{ tabId: string; control: { leaseId: string } | null }>,
  ) {
    const added = tabs.filter(
      (tab) =>
        tab.control?.leaseId === target.leaseId &&
        !target.leasedTabIds.includes(tab.tabId),
    );
    target.leasedTabIds.push(...added.map((tab) => tab.tabId));
    return added.length > 0;
  }
  async function owned(threadId: string, sessionId: string) {
    const record = recordSchema.parse(
      await bb.storage.kv.get(keyFor(threadId, sessionId)),
    );
    if (record.session.threadId !== threadId || record.session.id !== sessionId)
      throw new Error("Session does not belong to this thread");
    return active.get(sessionId) ?? record;
  }
  async function releaseDesktop(
    target: DesktopTarget,
    state: "stopped" | "closed",
  ): Promise<PromiseSettledResult<unknown>[]> {
    const scope = {
      hostId: target.hostId,
      instanceId: target.instanceId,
      generation: target.generation,
      threadId: target.threadId,
    };
    await desktop.listTabs(scope).then(
      ({ tabs }) => trackLeasedTabs(target, tabs),
      () => {},
    );
    const results: PromiseSettledResult<unknown>[] = await Promise.allSettled([
      desktop.releaseControl({ ...scope, leaseId: target.leaseId }),
    ]);
    const createdTabIds = new Set(target.leasedTabIds);
    if (target.owned) createdTabIds.add(target.tabId);
    else createdTabIds.delete(target.tabId);
    if (state === "closed" && createdTabIds.size > 0)
      results.push(
        ...(await desktop.listTabs(scope).then(
          ({ tabs }) =>
            Promise.allSettled(
              tabs
                .filter((tab) => createdTabIds.has(tab.tabId))
                .map((tab) => desktop.closeTab({ ...scope, tabId: tab.tabId })),
            ),
          (reason: unknown) => [{ status: "rejected" as const, reason }],
        )),
      );
    return results;
  }
  async function finish(
    record: RecordEntry,
    requested: "stopped" | "closed",
  ): Promise<Session> {
    try {
      return await finishOnce(record, requested);
    } catch (error) {
      const session = record.session;
      if (holds.has(session.id)) {
        session.state = "closed";
        active.delete(session.id);
        retries.set(session.id, { record, after: Date.now() + 15000 });
        coordinator.record(
          session.hostId,
          session.profile!,
          "cleanup pending",
          session.threadId,
        );
      }
      throw error;
    }
  }
  async function finishOnce(
    record: RecordEntry,
    requested: "stopped" | "closed",
  ): Promise<Session> {
    const existing = cleanup.get(record.session.id);
    if (existing) {
      if (existing.state === "closed" || existing.state === requested)
        return existing.work;
      await existing.work.catch(() => {});
      return finish(record, requested);
    }
    const previous = recordSchema.safeParse(
      await bb.storage.kv.get(
        keyFor(record.session.threadId, record.session.id),
      ),
    );
    if (cleanup.has(record.session.id)) return finish(record, requested);
    const closed =
      record.session.state === "closed" ||
      (previous.success && previous.data.session.state === "closed");
    if (
      previous.success &&
      previous.data.session.state === "closed" &&
      !previous.data.cleanupPending
    )
      return previous.data.session;
    const state = closed ? "closed" : requested;
    const work = (async () => {
      const { session } = record;
      opening.get(session.id)?.abort();
      if (state === "closed") active.delete(session.id);
      else active.set(session.id, record);
      subscriptions.get(session.id)?.dispose();
      subscriptions.delete(session.id);
      session.state = state;
      record.cleanupPending = true;
      await save(record);
      const results = (
        await Promise.all([
          Promise.allSettled([
            host.call(
              "close",
              { sessionId: session.id },
              { hostId: session.hostId, signal: AbortSignal.timeout(10_000) },
            ),
          ]),
          record.desktop ? releaseDesktop(record.desktop, state) : [],
        ])
      ).flat();
      const failures = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      record.cleanupPending = failures.length > 0;
      if (!record.cleanupPending) release(session);
      await save(record);
      if (failures.length > 0) {
        const reasons = failures
          .map((reason) =>
            reason instanceof Error ? reason.message : String(reason),
          )
          .join("; ");
        bb.log.warn(
          `Browser Automation cleanup on host ${session.hostId} failed: ${reasons}`,
        );
        throw new Error(
          `Browser session ${state}, but cleanup on host ${session.hostId} failed: ${reasons}. Run close to retry.`,
        );
      }
      return session;
    })();
    cleanup.set(record.session.id, { state, work });
    try {
      return await work;
    } finally {
      cleanup.delete(record.session.id);
    }
  }
  const unfinished: RecordEntry[] = [];
  for (const key of await bb.storage.kv.list("sessions/")) {
    const parsed = recordSchema.safeParse(await bb.storage.kv.get(key));
    if (!parsed.success) continue;
    if (parsed.data.session.state === "closed" && !parsed.data.cleanupPending)
      continue;
    unfinished.push(parsed.data);
  }
  bb.background.service("restart-cleanup", {
    async start() {
      for (const record of unfinished.splice(0))
        await finish(record, "closed").catch(() =>
          bb.log.warn(
            "Browser Automation restart cleanup will need the owning desktop to reconnect",
          ),
        );
    },
  });
  function threadSignal(threadId: string, signal: AbortSignal) {
    let threadLifecycle = threadLifecycles.get(threadId);
    if (!threadLifecycle) {
      threadLifecycle = new AbortController();
      threadLifecycles.set(threadId, threadLifecycle);
    }
    return AbortSignal.any([signal, threadLifecycle.signal]);
  }
  async function open(
    input: z.output<typeof rpcContract.open.input>,
    signal: AbortSignal,
  ): Promise<Session> {
    signal = threadSignal(input.threadId, signal);
    signal.throwIfAborted();
    await bb.sdk.threads.get({ threadId: input.threadId });
    signal.throwIfAborted();
    const profile =
      input.selection.backend === "local" ? input.selection.profile : undefined;
    if (input.waitSeconds && !profile)
      throw new Error("Queueing requires a named profile");
    const leave = profile
      ? await coordinator.enter(
          profileKey(input.selection.hostId, profile),
          input.threadId,
          signal,
          input.waitSeconds,
        )
      : undefined;
    if (active.size >= 64 || signal.aborted) {
      leave?.();
      signal.throwIfAborted();
      throw new Error(
        "Browser session limit reached; close an existing session",
      );
    }
    const now = Date.now();
    const session: Session = {
      id: randomUUID(),
      threadId: input.threadId,
      hostId: input.selection.hostId,
      backend: input.selection.backend,
      ...(profile && { profile }),
      state: "ready",
      createdAt: now,
      expiresAt: now + idleTimeoutMs,
    };
    if (leave) holds.set(session.id, leave);
    const record: RecordEntry = {
      session,
      desktop: null,
      lastUsed: now,
      cleanupPending: false,
    };
    const retirement = new AbortController();
    opening.set(session.id, retirement);
    signal = AbortSignal.any([signal, retirement.signal]);
    let connectionUrl: string | undefined;
    let created: {
      hostId: string;
      instanceId: string;
      generation: string;
      threadId: string;
      tabId: string;
    } | null = null;
    try {
      if (input.selection.backend === "desktop") {
        const selection = input.selection;
        const { instances } = await desktop.listInstances({
          hostId: selection.hostId,
        });
        const instance = instances.find(
          (candidate) => candidate.instanceId === selection.instanceId,
        );
        if (!instance)
          throw new Error(
            "Selected desktop is unavailable; choose a connected instance explicitly",
          );
        const scope = {
          hostId: selection.hostId,
          instanceId: instance.instanceId,
          generation: instance.generation,
          threadId: input.threadId,
        };
        let tabId = selection.tabId;
        if (!tabId) {
          const result = await desktop.createTab({
            ...scope,
            url: "about:blank",
            presentation: "hidden",
          });
          tabId = result.tab.tabId;
          created = { ...scope, tabId };
        }
        const lease = await desktop.acquireControl({
          ...scope,
          tabIds: [tabId],
          controllerLabel: "Browser Automation",
          ttlMs: idleTimeoutMs,
        });
        record.desktop = {
          ...scope,
          leaseId: lease.leaseId,
          tabId,
          owned: selection.tabId === undefined,
          leasedTabIds: [],
        };
        const connection = await desktop.openConnection({
          ...scope,
          leaseId: lease.leaseId,
        });
        if (connection.hostId !== scope.hostId)
          throw new Error(
            "Desktop connection returned a different execution host",
          );
        connectionUrl = connection.wsEndpoint;
        session.expiresAt = Math.min(
          session.expiresAt,
          lease.expiresAt,
          connection.expiresAt,
        );
      }
      await save(record);
      active.set(session.id, record);
      while (true) {
        const runtime = await host.call(
          "prepare",
          {},
          { hostId: session.hostId, signal },
        );
        if (runtime.status === "ready") break;
        bb.log.info(
          `DevBrowser runtime on host ${session.hostId}: ${runtime.detail}`,
        );
      }
      await host.call(
        "open",
        {
          sessionId: session.id,
          ...(input.selection.backend === "local" && input.selection.profile
            ? { profile: input.selection.profile }
            : {}),
          ...(connectionUrl === undefined ? {} : { connectionUrl }),
          expiresAt: hardDeadline(session),
          idleTimeoutMs,
        },
        { hostId: session.hostId, signal },
      );
      signal.throwIfAborted();
      if (record.desktop) {
        const target = record.desktop;
        subscriptions.set(
          session.id,
          desktop.subscribe({
            hostId: target.hostId,
            instanceId: target.instanceId,
            generation: target.generation,
            threadId: target.threadId,
            onChange(result) {
              if (trackLeasedTabs(target, result.tabs))
                void save(record).catch(() => {});
              if (
                !result.tabs.some(
                  (tab) => tab.control?.leaseId === target.leaseId,
                )
              )
                void finish(record, "stopped").catch(() => {});
            },
            onError() {
              void finish(record, "stopped").catch(() => {});
            },
          }),
        );
      }
      if (profile)
        coordinator.record(session.hostId, profile, "opened", session.threadId);
      return session;
    } catch (error) {
      await finish(record, "closed").catch(() => {});
      if (created && !record.desktop)
        await desktop.closeTab(created).catch(() => {});
      throw error;
    } finally {
      opening.delete(session.id);
    }
  }
  async function touch(record: RecordEntry) {
    record.lastUsed = Date.now();
    record.session.expiresAt = Math.min(
      record.lastUsed + idleTimeoutMs,
      hardDeadline(record.session),
    );
    try {
      await save(record);
    } catch (error) {
      bb.log.warn(
        `Browser Automation could not persist session activity: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  async function run(
    input: z.output<typeof rpcContract.run.input>,
    signal: AbortSignal,
  ): Promise<RunOutput> {
    const record = await owned(input.threadId, input.sessionId);
    if (
      record.session.state !== "ready" ||
      Date.now() >= hardDeadline(record.session) ||
      (!busy.get(input.sessionId) && Date.now() >= record.session.expiresAt)
    )
      throw new Error("Session stopped or expired; open a new session");
    busy.set(input.sessionId, (busy.get(input.sessionId) ?? 0) + 1);
    try {
      await touch(record);
      const result = await host.call(
        "run",
        {
          sessionId: input.sessionId,
          script: input.script,
          timeoutMs: input.timeoutMs,
        },
        {
          hostId: record.session.hostId,
          signal,
          timeoutMs: input.timeoutMs + runCallGraceMs,
        },
      );
      if (result.exitCode === 124)
        await finish(record, "stopped").catch(() => {});
      return result;
    } catch (error) {
      await finish(record, "stopped").catch(() => {});
      throw error;
    } finally {
      const remaining = (busy.get(input.sessionId) ?? 1) - 1;
      if (remaining > 0) busy.set(input.sessionId, remaining);
      else busy.delete(input.sessionId);
      const current = active.get(input.sessionId);
      if (current?.session.state === "ready") await touch(current);
    }
  }
  async function preview(
    input: z.output<typeof rpcContract.preview.input>,
    signal: AbortSignal,
  ): Promise<PreviewOutput> {
    const { session } = await owned(input.threadId, input.sessionId);
    if (
      session.backend !== "local" ||
      session.state !== "ready" ||
      Date.now() >= session.expiresAt
    )
      return { session, frame: null };
    const { frame } = await host.call(
      "preview",
      {
        sessionId: session.id,
        afterSequence: input.afterSequence,
        waitMs: previewWaitMs,
        size: input.size,
      },
      { hostId: session.hostId, signal },
    );
    return { session, frame };
  }
  function handlers(
    signal: AbortSignal,
  ): PluginRpcHandlers<typeof rpcContract> {
    return {
      async move({ hostId, profile, action, confirm }) {
        if (profile !== confirm) throw new Error("Confirm the profile name");
        const key = profileKey(hostId, profile);
        const leave = await coordinator.enter(key, "settings", signal);
        try {
          await host.call(
            "move",
            { profile, action, confirm },
            { hostId, signal },
          );
          coordinator.notice(key, false);
          coordinator.record(hostId, profile, action);
          return null;
        } finally {
          leave();
        }
      },
      async reserve({ hostId, profile, threadId }) {
        const scope = threadSignal(threadId, signal);
        await bb.sdk.threads.get({ threadId });
        const data = await host.call("profiles", {}, { hostId, signal: scope });
        scope.throwIfAborted();
        if (!data.profiles.some((p) => p.name === profile && !p.busy))
          throw new Error("Choose an available profile");
        signal.throwIfAborted();
        const until = coordinator.reserve(
          profileKey(hostId, profile),
          threadId,
        );
        coordinator.record(hostId, profile, "reserved", threadId);
        return { until };
      },
      async reminder({ hostId, profile, threadId, needed }) {
        const scope = threadSignal(threadId, signal);
        await bb.sdk.threads.get({ threadId });
        const data = await host.call("profiles", {}, { hostId, signal: scope });
        scope.throwIfAborted();
        if (!data.profiles.some((p) => p.name === profile))
          throw new Error("Unknown profile");
        coordinator.notice(profileKey(hostId, profile), needed);
        coordinator.record(
          hostId,
          profile,
          needed ? "login requested" : "reminder cleared",
          threadId,
        );
        return null;
      },
      async profiles({ hostId }) {
        const hosts = await bb.sdk.hosts.list({ signal });
        const selected =
          hostId === undefined ? hosts : hosts.filter((h) => h.id === hostId);
        if (!selected.length && hostId !== undefined)
          throw new Error("Unknown machine");
        if (selected.length > 64)
          throw new Error("Select one machine with --machine");
        return Promise.all(
          selected.map(async ({ id, name, status }) => {
            const machine = { hostId: id, name };
            if (status !== "connected")
              return { ...machine, status: "offline" as const };
            try {
              const result = await host.call(
                "profiles",
                {},
                {
                  hostId: id,
                  signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
                },
              );
              const recent = coordinator.history(id);
              const profiles = result.profiles.map((item) => {
                const state = coordinator.describe(profileKey(id, item.name));
                return {
                  ...item,
                  ...state,
                  busy: item.busy || Boolean(state.owner),
                };
              });
              return {
                ...machine,
                status: "online" as const,
                ...result,
                profiles,
                ...(recent.length && { recent }),
              };
            } catch {
              signal.throwIfAborted();
              return { ...machine, status: "unavailable" as const };
            }
          }),
        );
      },
      async login({ hostId, profile }) {
        const machine = (await bb.sdk.hosts.list({ signal })).find(
          (h) => h.id === hostId,
        );
        if (machine?.status !== "connected")
          throw new Error("Select a connected machine");
        const leave = await coordinator.enter(
          profileKey(hostId, profile),
          "manual",
          signal,
        );
        try {
          const result = await host.call(
            "login",
            { profile },
            {
              hostId,
              signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
            },
          );
          manual.set(profileKey(hostId, profile), {
            hostId,
            profile,
            leave,
            expiresAt: result.expiresAt,
            checking: false,
          });
          coordinator.record(hostId, profile, "login window opened");
          return { hostId, profile, ...result };
        } catch (error) {
          leave();
          throw error;
        }
      },
      open: (input) => open(input, signal),
      async list({ threadId }) {
        const records = await Promise.all(
          (
            await bb.storage.kv.list(
              `sessions/${encodeURIComponent(threadId)}/`,
            )
          )
            .slice(-64)
            .map(
              async (key) =>
                recordSchema.parse(await bb.storage.kv.get(key)).session,
            ),
        );
        return records;
      },
      run: (input) => run(input, signal),
      pages: (input) =>
        run(
          { ...input, script: "await browser.listPages()", timeoutMs: 30_000 },
          signal,
        ),
      screenshot: (input) =>
        run(
          {
            ...input,
            script: `const page = await browser.getPage(${JSON.stringify(input.page)}); await page.shot({ type: "jpeg", maxEdge: 960, quality: 70 }); undefined`,
            timeoutMs: 30_000,
          },
          signal,
        ),
      preview: (input) => preview(input, signal),
      stop: async (input) =>
        finish(await owned(input.threadId, input.sessionId), "stopped"),
      close: async (input) =>
        finish(await owned(input.threadId, input.sessionId), "closed"),
    };
  }
  bb.rpc.register(rpcContract, handlers(lifecycle.signal));
  function dispatch(
    method: BrowserCliMethod,
    input: unknown,
    signal: AbortSignal,
  ) {
    const h = handlers(signal);
    switch (method) {
      case "reserve":
        return h.reserve(rpcContract.reserve.input.parse(input));
      case "reminder":
        return h.reminder(rpcContract.reminder.input.parse(input));
      case "profiles":
        return h.profiles(rpcContract.profiles.input.parse(input));
      case "login":
        return h.login(rpcContract.login.input.parse(input));
      case "open":
        return h.open(rpcContract.open.input.parse(input));
      case "list":
        return h.list(rpcContract.list.input.parse(input));
      case "run":
        return h.run(rpcContract.run.input.parse(input));
      case "pages":
        return h.pages(rpcContract.pages.input.parse(input));
      case "screenshot":
        return h.screenshot(rpcContract.screenshot.input.parse(input));
      case "preview":
        return h.preview(rpcContract.preview.input.parse(input));
      case "stop":
        return h.stop(rpcContract.stop.input.parse(input));
      case "close":
        return h.close(rpcContract.close.input.parse(input));
    }
  }
  bb.agents.configure(() => ({
    tools: [],
    skills: ["active-browser"],
    instructions:
      "List named profiles by machine with bb active-browser profiles. Only start login when the owner expects a window on that machine. Screenshots are available through the CLI; this plugin does not add an inline preview renderer.",
  }));
  async function executeCli(
    request: BrowserCliRequest,
    context: PluginCliContext,
  ) {
    try {
      const input = { ...request.input };
      const requestedHost = input.selection?.hostId ?? input.hostId;
      if (requestedHost !== undefined) {
        const target = requestedHost.trim();
        const hosts = await bb.sdk.hosts.list({ signal: context.signal });
        const idMatch = hosts.find((candidate) => candidate.id === target);
        const matches = idMatch
          ? [idMatch]
          : hosts.filter((candidate) => candidate.name === target);
        if (matches.length === 0)
          throw new Error(`Machine '${target}' was not found`);
        if (matches.length > 1)
          throw new Error(
            `Machine name '${target}' is ambiguous; use an exact host ID`,
          );
        if (input.selection)
          input.selection = { ...input.selection, hostId: matches[0].id };
        else input.hostId = matches[0].id;
      }
      if (request.scriptFile) {
        if (!request.scriptHost)
          throw new Error("Script file requires an explicit source host");
        const path = resolveHostPath({
          rootPath: context.cwd ?? "",
          path: request.scriptFile,
        });
        if (path === null)
          throw new Error(
            "Invalid script file path; relative paths require the invoking CLI working directory",
          );
        const file = await bb.sdk.files.read({
          hostId: request.scriptHost,
          path,
          signal: context.signal,
        });
        if (file.contentEncoding !== "utf8")
          throw new Error("Script file must be UTF-8 text");
        input.script = file.content;
      }
      const { threadId, ...profileInput } = input;
      const isProfileCommand =
        request.method === "profiles" || request.method === "login";
      if (isProfileCommand) await bb.sdk.threads.get({ threadId });
      const result = await dispatch(
        request.method,
        isProfileCommand ? profileInput : input,
        AbortSignal.any([
          context.signal ?? new AbortController().signal,
          lifecycle.signal,
        ]),
      );
      const output = rpcContract.run.output.safeParse(result);
      const previewed = rpcContract.preview.output.safeParse(result);
      const opened =
        request.method === "open"
          ? rpcContract.open.output.safeParse(result)
          : null;
      const printable = opened?.success
        ? {
            ...opened.data,
          }
        : output.success
          ? {
              ...output.data,
              hostId: (await owned(input.threadId, input.sessionId ?? ""))
                .session.hostId,
            }
          : previewed.success
            ? {
                session: previewed.data.session,
                frame: previewed.data.frame && {
                  sequence: previewed.data.frame.sequence,
                  mimeType: previewed.data.frame.mimeType,
                  width: previewed.data.frame.width,
                  height: previewed.data.frame.height,
                  url: previewed.data.frame.url,
                  title: previewed.data.frame.title,
                  bytes: Buffer.byteLength(previewed.data.frame.data, "base64"),
                },
              }
            : result;
      return {
        exitCode: output.success ? output.data.exitCode : 0,
        stdout: JSON.stringify(printable),
      };
    } catch (error) {
      throw browserCliFailure(error);
    }
  }
  bb.cli.register(createBrowserAutomationCli({ execute: executeCli }));
  for (const event of [
    "thread.archived",
    "thread.deleted",
    "thread.failed",
  ] as const) {
    bb.events.on(event, async ({ thread }) => {
      coordinator.forget(thread.id);
      threadLifecycles.get(thread.id)?.abort();
      threadLifecycles.delete(thread.id);
      const results = await Promise.allSettled(
        [...active.values()]
          .filter((record) => record.session.threadId === thread.id)
          .map((record) => finish(record, "closed")),
      );
      if (results.some((result) => result.status === "rejected")) {
        bb.log.warn(
          `Browser Automation cleanup for thread ${thread.id} needs its host to reconnect`,
        );
      }
    });
  }
  const timer = setInterval(() => {
    coordinator.sweep();
    for (const [id, retry] of retries) {
      if (Date.now() < retry.after || cleanup.has(id)) continue;
      retries.delete(id);
      const work = finish(retry.record, "closed").then(
        () => {},
        () => {},
      );
      pending.add(work);
      void work.finally(() => pending.delete(work));
    }
    for (const [key, entry] of manual) {
      if (entry.checking) continue;
      const done = () => {
        if (manual.get(key) !== entry) return;
        manual.delete(key);
        entry.leave();
      };
      if (Date.now() >= entry.expiresAt + 10000) {
        done();
        continue;
      }
      entry.checking = true;
      const check = host
        .call(
          "profiles",
          {},
          {
            hostId: entry.hostId,
            signal: AbortSignal.any([
              lifecycle.signal,
              AbortSignal.timeout(3000),
            ]),
          },
        )
        .then(
          (result) => {
            const profile = result.profiles.find(
              (p) => p.name === entry.profile,
            );
            if (profile ? !profile.busy : !result.truncated) done();
          },
          () => {},
        )
        .finally(() => {
          entry.checking = false;
        });
      pending.add(check);
      void check.finally(() => pending.delete(check));
    }
    for (const record of active.values()) {
      if (
        Date.now() < hardDeadline(record.session) &&
        (busy.get(record.session.id) ||
          Date.now() - record.lastUsed < idleTimeoutMs)
      )
        continue;
      const work = finish(record, "closed").then(
        () => {},
        () => {},
      );
      pending.add(work);
      void work.finally(() => pending.delete(work));
    }
  }, 1000);
  timer.unref();
  host.experimental_onWorkerExit(async ({ hostId }) => {
    await Promise.allSettled(
      [...active.values()]
        .filter((record) => record.session.hostId === hostId)
        .map((record) => finish(record, "closed")),
    );
  });
  bb.onDispose(async () => {
    lifecycle.abort();
    clearInterval(timer);
    for (const entry of manual.values()) entry.leave();
    manual.clear();
    await Promise.allSettled(
      [...retries.values()].map(({ record }) => finish(record, "closed")),
    );
    await Promise.allSettled(
      [...active.values()].map((record) => finish(record, "closed")),
    );
    await Promise.allSettled(pending);
  });
}
