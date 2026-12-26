// Relays a streaming Anthropic Messages response (server-sent events) to the app as simple
// newline-delimited JSON, so Coach replies can appear word by word instead of all at once after
// a long wait. Framework-free so it can be unit tested without a live API key.
//
// What the app receives, one JSON object per line:
//   {"t":"text","v":"..."}      a piece of the reply, in order
//   {"t":"done"}                the reply finished normally
//   {"t":"error","message":""}  the reply failed part-way; the app shows a retryable error
// Only reply text is forwarded: nothing else from Anthropic's stream (ids, token counts, raw
// events) reaches the browser.

const GENERIC_STREAM_ERROR = "The coach stopped mid-reply — please try again.";

// Parses one SSE event block ("event: x\ndata: {...}") into its JSON data, or null.
function parseEventBlock(block) {
  const dataLines = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return null;
  try {
    return JSON.parse(dataLines.join("\n"));
  } catch {
    return null;
  }
}

/**
 * @param {ReadableStream<Uint8Array>} body  the fetch() response body from Anthropic
 * @param {(event: object) => void} send    writes one event to the app
 * @returns {Promise<{ ok: boolean, usage: object }>} ok is true only when the reply finished
 *   normally (message_stop seen, no error event) — the caller only counts a monthly use then.
 */
export async function relayAnthropicStream(body, send) {
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  let ok = false;
  let failed = false;
  let errorSent = false;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const handle = (event) => {
    if (!event || failed) return;
    switch (event.type) {
      case "message_start":
        Object.assign(usage, pickUsage(event.message?.usage));
        break;
      case "content_block_delta":
        if (event.delta?.type === "text_delta" && event.delta.text) send({ t: "text", v: event.delta.text });
        break;
      case "message_delta":
        if (event.usage?.output_tokens != null) usage.output_tokens = event.usage.output_tokens;
        break;
      case "message_stop":
        ok = true;
        break;
      case "error":
        failed = true;
        errorSent = true;
        send({ t: "error", message: GENERIC_STREAM_ERROR });
        break;
      default:
        break; // ping, content_block_start/stop: nothing for the app
    }
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let sep;
      while ((sep = buffer.indexOf("\n\n")) !== -1) {
        handle(parseEventBlock(buffer.slice(0, sep)));
        buffer = buffer.slice(sep + 2);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handle(parseEventBlock(buffer));
  } catch {
    failed = true;
  }

  if (failed || !ok) {
    // Covers a dropped connection and a stream that ended without message_stop, as well as an
    // explicit error event (already reported above).
    if (!errorSent) send({ t: "error", message: GENERIC_STREAM_ERROR });
    return { ok: false, usage };
  }
  send({ t: "done" });
  return { ok: true, usage };
}

function pickUsage(u) {
  if (!u) return {};
  const out = {};
  for (const k of ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]) {
    if (typeof u[k] === "number") out[k] = u[k];
  }
  return out;
}
