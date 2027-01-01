import { setTimeout as pause } from "node:timers/promises";

type Entry = { threadId: string; token: symbol };
type Lane = {
  current?: Entry;
  reservation?: { threadId: string; until: number };
  queue: Entry[];
};

// Single BB server. The host filesystem lock is still authoritative across workers.
export class Coordinator {
  private lanes = new Map<string, Lane>();
  private notices = new Set<string>();
  private events: {
    time: number;
    hostId: string;
    profile: string;
    action: string;
    threadId?: string;
  }[] = [];

  history(hostId: string) {
    return this.events.filter((event) => event.hostId === hostId).slice(0, 10);
  }
  record(hostId: string, profile: string, action: string, threadId?: string) {
    this.events.unshift({
      time: Date.now(),
      hostId,
      profile,
      action,
      threadId,
    });
    this.events.length = Math.min(this.events.length, 100);
  }
  notice(key: string, needed: boolean) {
    if (needed) {
      if (this.notices.size >= 256)
        throw new Error("Too many pending reminders");
      this.notices.add(key);
    } else this.notices.delete(key);
  }
  private read(key: string) {
    const lane = this.lanes.get(key);
    if (lane?.reservation && lane.reservation.until <= Date.now())
      delete lane.reservation;
    if (lane && !lane.current && !lane.reservation && !lane.queue.length) {
      this.lanes.delete(key);
      return;
    }
    return lane;
  }
  describe(key: string) {
    const lane = this.read(key);
    return {
      ...(lane?.current && { owner: lane.current.threadId }),
      ...(lane?.reservation && { reservation: lane.reservation }),
      ...(lane?.queue.length && { waiting: lane.queue.length }),
      ...(this.notices.has(key) && { needsLogin: true }),
    };
  }
  reserve(key: string, threadId: string) {
    const lane = this.read(key);
    if (lane || this.lanes.size >= 256)
      throw new Error("Profile is busy or reserved");
    const until = Date.now() + 300000;
    this.lanes.set(key, { queue: [], reservation: { threadId, until } });
    return until;
  }
  forget(threadId: string) {
    for (const [key, lane] of this.lanes) {
      if (lane.reservation?.threadId === threadId) delete lane.reservation;
      this.read(key);
    }
  }
  sweep() {
    for (const key of this.lanes.keys()) this.read(key);
  }
  async enter(
    key: string,
    threadId: string,
    signal: AbortSignal,
    waitSeconds = 0,
  ) {
    signal.throwIfAborted();
    const lane: Lane = this.read(key) ?? { queue: [] };
    if (
      lane.queue.length >= 16 ||
      (!this.lanes.has(key) && this.lanes.size >= 256)
    )
      throw new Error("Profile queue full");
    const ticket = { threadId, token: Symbol() };
    const priority = lane.reservation?.threadId === threadId;
    if (priority) lane.queue.unshift(ticket);
    else lane.queue.push(ticket);
    this.lanes.set(key, lane);
    const deadline = Date.now() + waitSeconds * 1000;
    try {
      while (
        lane.current ||
        lane.queue[0] !== ticket ||
        (lane.reservation && lane.reservation.threadId !== threadId)
      ) {
        if (Date.now() >= deadline)
          throw new Error("Profile busy or reserved. Try again after release.");
        await pause(150, undefined, { signal });
        this.read(key);
        if (Date.now() >= deadline) throw new Error("Profile queue timed out");
      }
      lane.current = ticket;
      delete lane.reservation;
      return () => {
        if (lane.current === ticket) delete lane.current;
        this.read(key);
      };
    } finally {
      lane.queue.splice(lane.queue.indexOf(ticket), 1);
      this.read(key);
    }
  }
}
export const profileKey = (host: string, profile: string) =>
  JSON.stringify([host, profile]);
