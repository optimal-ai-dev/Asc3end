import { describe, it, expect, vi, beforeEach } from "vitest";

const { usage } = vi.hoisted(() => ({ usage: { count: 0, increments: [] } }));
vi.mock("../lib/supabaseAdmin.js", () => ({
  supabaseAdmin: {
    auth: { getUser: async () => ({ data: { user: { id: "user-1", email: "a@example.com" } }, error: null }) },
    from() {
      return { select() { return { eq() { return { async maybeSingle() { return { data: null, error: null }; } }; } }; } };
    },
  },
}));
vi.mock("../lib/rateLimit.js", () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
vi.mock("../lib/adminAccess.js", () => ({ isAdminUser: () => false, isPremiumUser: () => false }));
vi.mock("../lib/monthlyUsage.js", () => ({
  getMonthlyUsage: vi.fn(async () => usage.count),
  incrementMonthlyUsage: vi.fn(async (_u, feature, prev) => { usage.increments.push([feature, prev + 1]); }),
}));

const handler = (await import("./claude.js")).default;

function sseBody(events) {
  const text = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  return new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } });
}
function fakeRes() {
  const res = { statusCode: null, headers: {}, chunks: [], ended: false, body: null, headersSent: false };
  res.status = (code) => { res.statusCode = code; return res; };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.write = (chunk) => { res.headersSent = true; res.chunks.push(chunk); return true; };
  res.end = () => { res.ended = true; };
  res.json = (data) => { res.body = data; return res; };
  return res;
}
const req = (body) => ({ method: "POST", headers: { authorization: "Bearer t" }, body });
const coachBody = { feature: "coach", stream: true, max_tokens: 900, messages: [{ role: "user", content: "hi" }] };
const events = (res) => res.chunks.join("").trim().split("\n").map((l) => JSON.parse(l));

beforeEach(() => {
  usage.count = 0;
  usage.increments = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("api/claude streaming", () => {
  it("relays a Coach reply as it streams and counts one monthly use when it finishes", async () => {
    globalThis.fetch = vi.fn(async (_u, init) => {
      expect(JSON.parse(init.body).stream).toBe(true);
      return new Response(sseBody([
        { type: "message_start", message: { usage: { input_tokens: 10 } } },
        { type: "content_block_delta", delta: { type: "text_delta", text: "Go " } },
        { type: "content_block_delta", delta: { type: "text_delta", text: "lift" } },
        { type: "message_stop" },
      ]), { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    const res = fakeRes();
    await handler(req(coachBody), res);
    expect(res.headers["content-type"]).toContain("application/x-ndjson");
    expect(events(res)).toEqual([{ t: "text", v: "Go " }, { t: "text", v: "lift" }, { t: "done" }]);
    expect(res.ended).toBe(true);
    expect(usage.increments).toEqual([["coach", 1]]);
  });

  it("doesn't count a use when the reply breaks off", async () => {
    globalThis.fetch = vi.fn(async () => new Response(sseBody([
      { type: "content_block_delta", delta: { type: "text_delta", text: "Go " } },
      { type: "error", error: { type: "overloaded_error" } },
    ]), { status: 200 }));
    const res = fakeRes();
    await handler(req(coachBody), res);
    expect(events(res).at(-1).t).toBe("error");
    expect(usage.increments).toEqual([]);
  });

  it("returns Anthropic's error as plain JSON when it fails before the reply starts", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ type: "error", error: { message: "overloaded" } }), { status: 529 }));
    const res = fakeRes();
    await handler(req(coachBody), res);
    expect(res.statusCode).toBe(529);
    expect(res.chunks).toEqual([]);
    expect(usage.increments).toEqual([]);
  });

  it("still blocks a Free user who is out of messages before calling Anthropic", async () => {
    usage.count = 999;
    globalThis.fetch = vi.fn();
    const res = fakeRes();
    await handler(req(coachBody), res);
    expect(res.statusCode).toBe(402);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
