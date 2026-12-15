import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { claude } = vi.hoisted(() => ({ claude: { onText: null, resolve: null, reject: null } }));
vi.mock("../lib/claudeClient", () => ({
  extractJSON: (t) => JSON.parse(t),
  callClaude: vi.fn((_m, _t, _tools, _s, _f, onText) => new Promise((resolve, reject) => {
    claude.onText = onText; claude.resolve = resolve; claude.reject = reject;
  })),
}));
vi.mock("../lib/storage", () => ({ loadKey: vi.fn(async () => null), saveKey: vi.fn(async () => true) }));
vi.mock("../lib/analytics", () => ({ logEvent: vi.fn() }));
vi.mock("react-markdown", () => ({ default: ({ children }) => <div>{children}</div> }));

const { Coach, looksLikeWorkoutJson } = await import("./Coach");

const profile = { name: "Tess", goal: "build", experience: "beginner", weightKg: 80, heightCm: 180, age: 30, sex: "male", trainingDays: 3, coachingStyle: "balanced" };
let container, root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const lastAiBubble = () => [...container.querySelectorAll(".chat-bubble-ai")].at(-1)?.textContent;
const tick = () => act(() => new Promise((r) => setTimeout(r, 5)));

async function send(text) {
  const box = container.querySelector('textarea[aria-label="Message your coach"]');
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  await act(async () => { setter.call(box, text); box.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => { container.querySelector('button[aria-label="Send message"]').click(); });
}

describe("Coach streaming", () => {
  it("shows the reply as it streams in, then keeps the finished reply", async () => {
    await act(async () => { root.render(<Coach profile={profile} workouts={[]} isPremium usage={{}} onUpdateProfile={() => {}} />); });
    await tick();
    await send("How do I progress bench?");
    expect(lastAiBubble()).toMatch(/Thinking/);

    await act(async () => { claude.onText("Add 2.5kg"); });
    await tick();
    expect(lastAiBubble()).toBe("Add 2.5kg");

    await act(async () => { claude.onText("Add 2.5kg when you hit 8 reps."); claude.resolve("Add 2.5kg when you hit 8 reps."); });
    await tick();
    expect(lastAiBubble()).toBe("Add 2.5kg when you hit 8 reps.");
    expect(container.textContent).not.toMatch(/Thinking/);
  });

  it("shows a progress line instead of raw JSON while a workout streams", async () => {
    await act(async () => { root.render(<Coach profile={profile} workouts={[]} isPremium usage={{}} onUpdateProfile={() => {}} />); });
    await tick();
    await send("Give me a workout");
    await act(async () => { claude.onText('{"type":"workout","title":"Upp'); });
    await tick();
    expect(lastAiBubble()).toMatch(/Building your workout/);
    expect(container.textContent).not.toContain('"type"');
  });

  it("drops the partial reply and offers Retry if the stream breaks off", async () => {
    await act(async () => { root.render(<Coach profile={profile} workouts={[]} isPremium usage={{}} onUpdateProfile={() => {}} />); });
    await tick();
    await send("Hi");
    await act(async () => { claude.onText("Half a"); });
    await tick();
    await act(async () => { claude.reject(new Error("The coach stopped mid-reply — please try again.")); });
    await tick();
    expect(lastAiBubble()).toContain("stopped mid-reply");
    expect(container.textContent).not.toContain("Half a");
    expect(container.textContent).toContain("Retry");
  });
});

describe("looksLikeWorkoutJson", () => {
  it("spots a JSON reply but not prose", () => {
    expect(looksLikeWorkoutJson('{"type":"workout"')).toBe(true);
    expect(looksLikeWorkoutJson("```json\n{")).toBe(true);
    expect(looksLikeWorkoutJson("Here's a plan: {")).toBe(false);
  });
});
