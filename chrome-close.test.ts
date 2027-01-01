import { afterEach, expect, test, vi } from "vitest";
import { closeChrome } from "./chrome-close.js";
afterEach(() => vi.unstubAllGlobals());

test("requests graceful browser shutdown without reading state", async () => {
  const sent: string[] = [];
  let closed = false;
  class Socket extends EventTarget {
    constructor(_endpoint: string) { super(); queueMicrotask(() => this.dispatchEvent(new Event("open"))); }
    send(value: string) { sent.push(value); this.dispatchEvent(new MessageEvent("message", { data: '{"id":1,"result":{}}' })); }
    close() { closed = true; }
  }
  vi.stubGlobal("WebSocket", Socket);
  await closeChrome("ws://127.0.0.1:1234/devtools/browser/test");
  expect(sent.map(x => JSON.parse(x))).toEqual([{ id: 1, method: "Browser.close" }]);
  expect(closed).toBe(true);
});

test("an unavailable browser cannot prevent supervisor cleanup forever", async () => {
  let closed = false;
  class Socket extends EventTarget { close() { closed = true; } }
  vi.stubGlobal("WebSocket", Socket);
  await closeChrome("ws://127.0.0.1:1234/devtools/browser/test", 10);
  expect(closed).toBe(true);
});
