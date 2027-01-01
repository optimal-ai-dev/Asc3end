import React from "react";
import { createRoot } from "react-dom/client";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act } from "react";
import { SetTable } from "./SetTable";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container, root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (props) => act(() => root.render(
  <SetTable exName="Bench" sets={[]} targetSets={3} previous={[]} suggestedWeight={null} onLog={() => {}} onRemove={() => {}} isPR={() => false} {...props} />
));
const byLabel = (l) => container.querySelector(`[aria-label="${l}"]`);

describe("SetTable", () => {
  it("shows one row per planned set, pre-filled from last session", () => {
    render({ previous: [{ weight: 80, reps: 8 }, { weight: 80, reps: 7 }] });
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(byLabel("Set 1 weight in kg for Bench").placeholder).toBe("80");
    expect(byLabel("Set 2 reps for Bench").placeholder).toBe("7");
    // Row 3 has no previous set of its own, so it borrows last session's final set.
    expect(byLabel("Set 3 reps for Bench").placeholder).toBe("7");
  });

  it("logs a set from its placeholders in one tap", () => {
    const onLog = vi.fn();
    render({ previous: [{ weight: 80, reps: 8 }], onLog });
    act(() => byLabel("Log set 1 of Bench").click());
    expect(onLog).toHaveBeenCalledWith({ weight: 80, reps: 8, type: "normal" });
  });

  it("does nothing when there's no value to log", () => {
    const onLog = vi.fn();
    render({ onLog });
    act(() => byLabel("Log set 1 of Bench").click());
    expect(onLog).not.toHaveBeenCalled();
  });

  it("cycles set type from the set number and logs it with the set", () => {
    const onLog = vi.fn();
    render({ previous: [{ weight: 40, reps: 10 }], onLog });
    act(() => byLabel("Set 1 type: Normal. Tap to change").click());
    expect(byLabel("Set 1 type: Warm-up. Tap to change").textContent).toBe("W");
    act(() => byLabel("Log set 1 of Bench").click());
    expect(onLog).toHaveBeenCalledWith({ weight: 40, reps: 10, type: "warmup" });
  });

  it("un-logs a done set from its check", () => {
    const onRemove = vi.fn();
    render({ sets: [{ weight: 80, reps: 8, type: "normal" }], onRemove });
    act(() => byLabel("Un-log set 1 of Bench").click());
    expect(onRemove).toHaveBeenCalledWith(0);
  });

  it("deletes a logged set from its bin button", () => {
    const onRemove = vi.fn();
    render({ sets: [{ weight: 80, reps: 8, type: "normal" }, { weight: 80, reps: 7, type: "normal" }], onRemove });
    act(() => byLabel("Delete set 2 of Bench").click());
    expect(onRemove).toHaveBeenCalledWith(1);
  });

  it("drops a pending row, keeping the typed values on the rows below", () => {
    render({});
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
    const input = byLabel("Set 3 weight in kg for Bench");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "90");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => byLabel("Delete set 2 of Bench").click());
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(byLabel("Set 2 weight in kg for Bench").value).toBe("90");
  });

  it("can drop every pending row and add one back", () => {
    render({ targetSets: 1 });
    act(() => byLabel("Delete set 1 of Bench").click());
    expect(container.querySelectorAll("tbody tr")).toHaveLength(0);
    act(() => [...container.querySelectorAll("button")].find((b) => b.textContent.includes("Add set")).click());
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  });
});
