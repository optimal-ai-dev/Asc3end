import { supabase } from "./supabase";
import { logEvent } from "./analytics";
import { captureMessage } from "./errorMonitoring";

/* Extracts the first complete, balanced JSON object from a text response — far more reliable than a
   greedy regex, since AI responses (especially web-search-grounded ones) often include a preamble,
   citations, or trailing notes around the actual JSON rather than returning it in pure isolation. */
export function extractJSON(text) {
  const clean = text.replace(/```json|```/g, "").trim();
  const start = clean.indexOf("{");
  if (start === -1) throw new Error("No JSON found in response");
  let depth = 0;
  for (let i = start; i < clean.length; i++) {
    if (clean[i] === "{") depth++;
    else if (clean[i] === "}") {
      depth--;
      if (depth === 0) return JSON.parse(clean.slice(start, i + 1));
    }
  }
  throw new Error("Incomplete JSON in response");
}

/* Shared response parser: detects the exceeded_limit shape and pulls out the text content,
   used by both callClaude and the food scanner's direct image-upload fetch. */
export function extractClaudeText(data) {
  if (data?.type === "exceeded_limit") {
    const resetsAt = data.resetsAt || data.resolved?.limit?.resets_at;
    const resetText = resetsAt
      ? new Date(typeof resetsAt === "number" ? resetsAt * 1000 : resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : "shortly";
    throw new Error(`Usage limit reached for now — this resets around ${resetText}. Try again after that, or check your Claude plan.`);
  }
  const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  if (!text) throw new Error("No response came back — try again.");
  return text;
}

// Every /api/claude call (Coach chat, plan generation, food estimate, meals search) funnels
// through here, which makes it the one place to record latency/failure for ALL AI request
// traffic instead of instrumenting each of those call sites separately. ok:false covers both
// network-level failures (timeout, offline) and non-2xx server responses; a graceful
// "exceeded_limit" response is intentionally logged as ok:true since it's an expected product
// state, not a system failure.
// `system` is a string, or a list of text blocks when part of it should be prompt-cached (see
// buildCoachSystem). The server picks the model, so none is sent from here.
// Pass `onText` to stream the reply (Coach chat only): it's called with the reply-so-far each time
// more text arrives, and the returned promise still resolves to the full reply at the end. Errors
// are thrown exactly as for a non-streamed call, including a reply that breaks off part-way.
export async function callClaude(messages, maxTokens = 1000, tools = null, system = null, feature = "estimate", onText = null) {
  const body = { max_tokens: maxTokens, messages, feature };
  if (onText) body.stream = true;
  if (tools) body.tools = tools;
  if (system) body.system = system;
  const controller = new AbortController();
  const startedAt = performance.now();
  const record = (ok, statusCode) => logEvent("ai_request_completed", { feature, durationMs: Math.round(performance.now() - startedAt), ok, statusCode: statusCode || 0 });
  // Matches the server's maxDuration (api/claude.js) minus a safety margin — web-search calls
  // (Meals Near You) can legitimately take 10-20+ seconds, so this needs real headroom.
  const timeout = setTimeout(() => controller.abort(), 55000);
  let response;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    response = await fetch("/api/claude", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timeout);
    const aborted = e.name === "AbortError";
    record(false, aborted ? 408 : 0);
    captureMessage(`AI request failed: ${feature} — ${aborted ? "timeout" : "network error"}`);
    if (aborted) throw new Error("The coach took too long to respond — try again.");
    throw new Error("Couldn't reach the coach — check your connection and try again.");
  }
  if (onText && response.ok && (response.headers.get("content-type") || "").includes("application/x-ndjson")) {
    // The timeout above keeps running while the reply streams in: the server stops at 60s too.
    try {
      const text = await readReplyStream(response, onText);
      record(true, response.status);
      return text;
    } catch (e) {
      record(false, e.name === "AbortError" ? 408 : response.status);
      captureMessage(`AI request failed: ${feature} — stream ${e.name === "AbortError" ? "timeout" : "interrupted"}`);
      if (e.name === "AbortError") throw new Error("The coach took too long to respond — try again.");
      throw e;
    } finally {
      clearTimeout(timeout);
    }
  }
  clearTimeout(timeout);
  let data;
  try {
    data = await response.json();
  } catch (e) {
    record(false, response.status);
    captureMessage(`AI request failed: ${feature} — unparseable response (${response.status})`);
    throw new Error(`The coach hit an unexpected error (${response.status}) — try again.`);
  }
  if (response.status === 402 && data?.error?.code === "premium_required") {
    record(true, response.status); // gated, not a failure
    const err = new Error(data.error.message || "This feature requires Asc3end Premium.");
    err.code = "premium_required";
    throw err;
  }
  if (response.status === 429 && data?.error?.code === "monthly_limit_reached") {
    record(true, response.status); // fair-use cap, an expected product state
    const err = new Error(data.error.message);
    err.code = "monthly_limit_reached";
    throw err;
  }
  if (!response.ok && data?.type !== "exceeded_limit") {
    record(false, response.status);
    captureMessage(`AI request failed: ${feature} — server error (${response.status})`);
    throw new Error(data?.error?.message || `The coach hit an error (${response.status}) — try again.`);
  }
  record(true, response.status);
  return extractClaudeText(data);
}

// Reads the server's newline-delimited JSON reply stream (see lib/anthropicStream.js).
async function readReplyStream(response, onText) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  const handleLine = (line) => {
    if (!line.trim()) return false;
    let event;
    try { event = JSON.parse(line); } catch { return false; }
    if (event.t === "text" && typeof event.v === "string") {
      text += event.v;
      onText(text);
    } else if (event.t === "error") {
      throw new Error(event.message || "The coach stopped mid-reply — please try again.");
    } else if (event.t === "done") {
      return true;
    }
    return false;
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (handleLine(line)) {
        reader.cancel().catch(() => {});
        if (!text) throw new Error("No response came back — try again.");
        return text;
      }
    }
  }
  if (handleLine(buffer + decoder.decode())) {
    if (!text) throw new Error("No response came back — try again.");
    return text;
  }
  // The connection closed without a "done" event: the reply was cut off.
  throw new Error("The coach stopped mid-reply — please try again.");
}
