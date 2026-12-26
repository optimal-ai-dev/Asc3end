import { describe, it, expect } from "vitest";
import { relayAnthropicStream } from "./anthropicStream.js";

function sse(events, { splitEvery = 0 } = {}) {
  const text = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const bytes = new TextEncoder().encode(text);
  const step = splitEvery || bytes.length;
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += step) controller.enqueue(bytes.slice(i, i + step));
      controller.close();
    },
  });
}

const start = { type: "message_start", message: { usage: { input_tokens: 120, cache_read_input_tokens: 80, output_tokens: 1 } } };
const delta = (text) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
const stop = { type: "message_stop" };

async function run(stream) {
  const sent = [];
  const result = await relayAnthropicStream(stream, (e) => sent.push(e));
  return { sent, result };
}

describe("relayAnthropicStream", () => {
  it("forwards only text, in order, then done", async () => {
    const { sent, result } = await run(sse([start, { type: "ping" }, delta("Hey "), delta("Tess"), { type: "message_delta", usage: { output_tokens: 7 } }, stop]));
    expect(sent).toEqual([{ t: "text", v: "Hey " }, { t: "text", v: "Tess" }, { t: "done" }]);
    expect(result.ok).toBe(true);
    expect(result.usage).toMatchObject({ input_tokens: 120, cache_read_input_tokens: 80, output_tokens: 7 });
  });

  it("handles events split across network chunks at any byte", async () => {
    const { sent, result } = await run(sse([start, delta("Bench "), delta("press — 3×8 😀"), stop], { splitEvery: 3 }));
    expect(sent.filter((e) => e.t === "text").map((e) => e.v).join("")).toBe("Bench press — 3×8 😀");
    expect(result.ok).toBe(true);
  });

  it("reports an error event as a failed reply (so no monthly use is counted)", async () => {
    const { sent, result } = await run(sse([start, delta("Hal"), { type: "error", error: { type: "overloaded_error", message: "internal detail" } }]));
    expect(sent.at(-1).t).toBe("error");
    expect(JSON.stringify(sent)).not.toContain("internal detail");
    expect(result.ok).toBe(false);
  });

  it("treats a stream that ends without message_stop as cut off", async () => {
    const { sent, result } = await run(sse([start, delta("Half a rep")]));
    expect(sent.at(-1).t).toBe("error");
    expect(result.ok).toBe(false);
  });

  it("treats a dropped connection as a failed reply", async () => {
    let pulls = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (pulls++ === 0) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta("Hi"))}\n\n`));
        else controller.error(new Error("socket hang up"));
      },
    });
    const { sent, result } = await run(stream);
    expect(sent).toEqual([{ t: "text", v: "Hi" }, { t: "error", message: expect.any(String) }]);
    expect(result.ok).toBe(false);
  });
});
