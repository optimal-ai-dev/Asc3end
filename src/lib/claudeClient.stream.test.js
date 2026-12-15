import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./supabase", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } } }));
vi.mock("./analytics", () => ({ logEvent: vi.fn() }));
vi.mock("./errorMonitoring", () => ({ captureMessage: vi.fn() }));

const { callClaude } = await import("./claudeClient");

function ndjsonResponse(lines, { splitEvery = 0, status = 200 } = {}) {
  const bytes = new TextEncoder().encode(lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
  const step = splitEvery || bytes.length;
  const body = new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += step) c.enqueue(bytes.slice(i, i + step));
      c.close();
    },
  });
  return new Response(body, { status, headers: { "content-type": "application/x-ndjson; charset=utf-8" } });
}

let lastBody;
function mockFetch(response) {
  globalThis.fetch = vi.fn(async (_url, init) => { lastBody = JSON.parse(init.body); return response; });
}

beforeEach(() => { lastBody = null; });

describe("callClaude streaming (Coach)", () => {
  it("asks for a stream, reports the reply so far as it arrives, and resolves to the full reply", async () => {
    mockFetch(ndjsonResponse([{ t: "text", v: "Push " }, { t: "text", v: "through ✓" }, { t: "done" }], { splitEvery: 4 }));
    const seen = [];
    const reply = await callClaude([{ role: "user", content: "hi" }], 900, null, "sys", "coach", (t) => seen.push(t));
    expect(lastBody.stream).toBe(true);
    expect(seen).toEqual(["Push ", "Push through ✓"]);
    expect(reply).toBe("Push through ✓");
  });

  it("throws a retryable error when the reply breaks off part-way", async () => {
    mockFetch(ndjsonResponse([{ t: "text", v: "Half" }, { t: "error", message: "The coach stopped mid-reply — please try again." }]));
    await expect(callClaude([{ role: "user", content: "hi" }], 900, null, "sys", "coach", () => {})).rejects.toThrow("stopped mid-reply");
  });

  it("throws when the connection closes without finishing", async () => {
    mockFetch(ndjsonResponse([{ t: "text", v: "Half" }]));
    await expect(callClaude([{ role: "user", content: "hi" }], 900, null, "sys", "coach", () => {})).rejects.toThrow("stopped mid-reply");
  });

  it("still handles the usual JSON errors (e.g. out of free messages) when streaming was asked for", async () => {
    mockFetch(new Response(JSON.stringify({ error: { message: "You've used all 5 free coach messages", code: "premium_required" } }), { status: 402, headers: { "content-type": "application/json" } }));
    await expect(callClaude([{ role: "user", content: "hi" }], 900, null, "sys", "coach", () => {})).rejects.toMatchObject({ code: "premium_required" });
  });

  it("doesn't ask for a stream without a callback", async () => {
    mockFetch(new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }] }), { status: 200, headers: { "content-type": "application/json" } }));
    expect(await callClaude([{ role: "user", content: "hi" }], 100, null, null, "estimate")).toBe("ok");
    expect(lastBody.stream).toBeUndefined();
  });
});
