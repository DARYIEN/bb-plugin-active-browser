import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import type { rpcContract } from "./contracts.js";

type Machines = z.output<typeof rpcContract.profiles.output>;
type Actions = {
  move(input: z.input<typeof rpcContract.move.input>): Promise<null>;
  load(): Promise<Machines>;
  login(hostId: string, profile: string): Promise<{ expiresAt: number }>;
};
const button =
  "rounded-md border border-border bg-background px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50 focus-visible:outline-2";

export function ProfilePanel({ load, login, move }: Actions) {
  const [machines, setMachines] = useState<Machines>();
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<{
    hostId: string;
    profile: string;
    action: "archive" | "restore";
  }>();
  const sequence = useRef(0);

  async function refresh() {
    const id = ++sequence.current;
    setWorking(true);
    setError("");
    try {
      const updated = await load();
      if (sequence.current === id) setMachines(updated);
    } catch {
      if (sequence.current === id) {
        setMachines(undefined);
        setError(
          "Could not load profiles. Check the BB connection and refresh.",
        );
      }
    } finally {
      if (sequence.current === id) setWorking(false);
    }
  }
  useEffect(() => {
    void refresh();
    return () => {
      sequence.current++;
    };
  }, []);

  async function signIn(
    host: Machines[number],
    profile: string,
    form?: HTMLFormElement,
  ) {
    const id = ++sequence.current;
    setWorking(true);
    setMessage("");
    setError("");
    try {
      const { expiresAt } = await login(host.hostId, profile);
      if (sequence.current !== id) return;
      form?.reset();
      setMessage(
        "On " +
          host.name +
          ", use the new Chrome window for " +
          profile +
          ". Close it when done, then refresh. It closes automatically at " +
          new Date(expiresAt).toLocaleTimeString() +
          ".",
      );
      await refresh();
    } catch {
      if (sequence.current !== id) return;
      setError(
        "Could not open Chrome. Refresh and check the profile lock, display and sandbox on " +
          host.name +
          ".",
      );
      setWorking(false);
    }
  }

  function archiveControl(
    hostId: string,
    profile: string,
    action: "archive" | "restore",
    disabled: boolean,
  ) {
    const label = action === "archive" ? "Archive" : "Restore";
    if (
      !pending ||
      pending.hostId !== hostId ||
      pending.profile !== profile ||
      pending.action !== action
    )
      return (
        <button
          type="button"
          className={button}
          disabled={disabled || working}
          aria-label={label + " " + profile}
          onClick={() => setPending({ hostId, profile, action })}
        >
          {label}
        </button>
      );
    return (
      <form
        className="flex w-full flex-wrap gap-2"
        onSubmit={async (event) => {
          event.preventDefault();
          const confirm = String(
            new FormData(event.currentTarget).get("confirm"),
          );
          if (confirm !== profile) {
            setError("Type the profile name exactly.");
            return;
          }
          const id = ++sequence.current;
          setWorking(true);
          setMessage("");
          setError("");
          try {
            await move({ hostId, profile, action, confirm });
            if (sequence.current !== id) return;
            setPending(undefined);
            setMessage(
              profile +
                (action === "archive"
                  ? " archived. You can restore it on this machine."
                  : " restored."),
            );
            await refresh();
          } catch {
            if (sequence.current === id) {
              setError(
                "Profile change failed. Refresh to check the lock and current location.",
              );
              setWorking(false);
            }
          }
        }}
      >
        <label className="w-full">
          {action === "archive"
            ? "Keep this profile on this machine and block its use."
            : "Return this profile to the available list."}{" "}
          Type {profile} to confirm.
          <input
            required
            name="confirm"
            maxLength={63}
            autoComplete="off"
            disabled={working}
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2"
          />
        </label>
        <button className={button} disabled={disabled || working}>
          {label} profile
        </button>
        <button
          className={button}
          type="button"
          disabled={working}
          onClick={() => {
            setPending(undefined);
            setError("");
          }}
        >
          Cancel
        </button>
      </form>
    );
  }

  return (
    <section
      className="flex min-w-0 flex-col gap-3 text-sm text-foreground"
      style={{ overflowWrap: "anywhere" }}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Browser profiles</h2>
        <button
          type="button"
          className={button}
          disabled={working}
          onClick={() => {
            setMessage("");
            void refresh();
          }}
        >
          Refresh
        </button>
      </header>
      <p className="text-muted-foreground">
        Sign in on the selected machine’s private desktop. Close Chrome before
        starting a task. Available profiles may still need a site login.
      </p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div role="status" hidden={!working && !message}>
        {working ? "Connecting…" : message}
      </div>
      {machines?.length === 0 && <p>No machines connected to BB.</p>}
      {machines?.map((host) => (
        <article
          key={host.hostId}
          className="min-w-0 overflow-hidden rounded-xl border border-border bg-card"
        >
          <header className="flex flex-wrap items-center justify-between gap-2 bg-muted px-4 py-3">
            <div className="min-w-0">
              <h3 className="font-semibold">{host.name}</h3>
              <code className="text-xs text-muted-foreground">
                {host.hostId}
              </code>
            </div>
            <span className="text-xs font-medium">
              {host.status === "online"
                ? "Connected"
                : host.status === "offline"
                  ? "Offline"
                  : "Worker unavailable"}
            </span>
          </header>
          {host.status === "online" && (
            <div className="divide-y divide-border">
              {host.readiness && host.readiness !== "executable" && (
                <p role="alert" className="px-4 py-3">
                  {host.readiness === "root"
                    ? "Run the browser worker as a non-root user."
                    : "Install a sandboxed Chrome or Chromium on this machine."}
                </p>
              )}
              {!host.profiles.length && (
                <p className="px-4 py-3 text-muted-foreground">
                  No saved profiles
                </p>
              )}
              {host.profiles.map((item) => (
                <div
                  key={item.name}
                  className="flex flex-wrap items-center gap-3 px-4 py-3"
                >
                  <code
                    className="min-w-0 flex-1 text-sm"
                    style={{ flexBasis: 120 }}
                  >
                    {item.name}
                  </code>
                  <span className="inline-flex items-center gap-2 text-xs">
                    <span
                      aria-hidden
                      className="size-2 rounded-full bg-current"
                      style={{ opacity: item.busy ? 1 : 0.38 }}
                    />
                    {item.busy
                      ? "In use"
                      : item.reservation
                        ? "Reserved"
                        : "Available"}
                  </span>
                  {host.display && (
                    <button
                      className={button}
                      type="button"
                      aria-label={
                        "Sign in to " + item.name + " on " + host.name
                      }
                      disabled={
                        working ||
                        item.busy ||
                        !!item.reservation ||
                        host.readiness === "missing" ||
                        host.readiness === "root"
                      }
                      onClick={() => void signIn(host, item.name)}
                    >
                      Sign in
                    </button>
                  )}
                  {archiveControl(
                    host.hostId,
                    item.name,
                    "archive",
                    item.busy || !!item.reservation,
                  )}
                  {(item.owner ||
                    item.waiting ||
                    item.reservation ||
                    item.needsLogin) && (
                    <div className="w-full text-xs text-muted-foreground">
                      {item.owner && <p>Held by {item.owner}</p>}
                      {item.reservation && (
                        <p>
                          Reserved for {item.reservation.threadId} until{" "}
                          {new Date(
                            item.reservation.until,
                          ).toLocaleTimeString()}
                        </p>
                      )}
                      {!!item.waiting && <p>Waiting threads: {item.waiting}</p>}
                      {item.needsLogin && (
                        <p role="status">
                          A task requested sign-in. Verify the site before
                          continuing.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ))}
              {host.archived?.map((name) => (
                <div
                  key={"archive/" + name}
                  className="flex flex-wrap items-center gap-2 px-4 py-3"
                >
                  <span>Archived · {name}</span>
                  {archiveControl(host.hostId, name, "restore", false)}
                </div>
              ))}
              {!!host.recent?.length && (
                <details className="px-4 py-3">
                  <summary className="cursor-pointer font-medium">
                    Recent activity
                  </summary>
                  {host.recent.map((event, i) => (
                    <p key={i} className="mt-1 text-xs">
                      {new Date(event.time).toLocaleTimeString()} ·{" "}
                      {event.profile} · {event.action} {event.threadId}
                    </p>
                  ))}
                </details>
              )}
              {host.truncated && (
                <p className="px-4 py-2">Showing the first 100 profiles.</p>
              )}
              {host.readiness === "missing" ||
              host.readiness === "root" ? null : host.display ? (
                <details className="px-4 py-3">
                  <summary className="cursor-pointer font-medium">
                    New profile
                  </summary>
                  <form
                    className="mt-3 flex flex-wrap items-end gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const name = String(
                        new FormData(event.currentTarget).get("profile"),
                      );
                      void signIn(host, name, event.currentTarget);
                    }}
                  >
                    <label
                      className="min-w-0 flex-1"
                      style={{ flexBasis: 160 }}
                    >
                      Profile name
                      <input
                        disabled={working}
                        required
                        name="profile"
                        pattern="[a-z0-9][a-z0-9\-]{0,62}"
                        maxLength={63}
                        autoComplete="off"
                        className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2"
                        placeholder="work"
                      />
                    </label>
                    <button type="submit" className={button} disabled={working}>
                      Open Chrome
                    </button>
                    <p className="w-full text-xs text-muted-foreground">
                      Start with a lowercase letter or digit. Hyphens are
                      allowed after it. An existing name reopens that profile.
                    </p>
                  </form>
                </details>
              ) : (
                <p className="px-4 py-3 text-xs text-muted-foreground">
                  No desktop detected. Run the sign-in helper on this machine
                  with a private display.
                </p>
              )}
            </div>
          )}
        </article>
      ))}
    </section>
  );
}
