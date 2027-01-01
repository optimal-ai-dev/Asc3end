import { describe, it, expect } from "vitest";
import { localIso, parseIsoDate, todayStr } from "./dateUtils";
import { summarizeRecentWorkouts } from "./workoutMath";
import { muscleRecovery, muscleReadiness } from "./workoutHelpers";
import { cleanOffBrand } from "./foodData.js";

describe("local calendar dates", () => {
  it("localIso uses the local calendar day, not UTC", () => {
    const d = new Date(2027, 0, 2, 1, 30); // 1:30am local, 2 Jan
    expect(localIso(d)).toBe("2027-01-02");
    expect(localIso(new Date(2027, 11, 31, 23, 59))).toBe("2027-12-31");
  });
  it("parseIsoDate gives local midnight of that day and round-trips", () => {
    const d = parseIsoDate("2027-03-09");
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2027, 2, 9, 0]);
    expect(localIso(d)).toBe("2027-03-09");
  });
  it("todayStr matches the local date", () => {
    expect(todayStr()).toBe(localIso(new Date()));
  });
});

describe("summarizeRecentWorkouts (what the Coach sees)", () => {
  const workouts = [
    { date: "2027-01-01", exercises: [{ name: "Old Lift", sets: [{ weight: 10, reps: 10 }] }] },
    { date: "2027-01-02", exercises: [
      { name: "Barbell Bench Press", sets: [{ weight: 60, reps: 8 }, { weight: 62.5, reps: 6 }] },
      { name: "Back Squat", sets: [] },
    ] },
  ];
  it("includes weight and reps for every logged set", () => {
    expect(summarizeRecentWorkouts(workouts)).toContain("2027-01-02: Barbell Bench Press 60kg×8, 62.5kg×6");
  });
  it("leaves out exercises that were added but never logged", () => {
    expect(summarizeRecentWorkouts(workouts)).not.toContain("Back Squat");
  });
  it("keeps only the most recent sessions, oldest first", () => {
    expect(summarizeRecentWorkouts(workouts, 1)).not.toContain("Old Lift");
    expect(summarizeRecentWorkouts(workouts).indexOf("Old Lift")).toBeLessThan(summarizeRecentWorkouts(workouts).indexOf("Bench"));
  });
  it("returns an empty string when nothing was logged", () => {
    expect(summarizeRecentWorkouts([{ date: "2027-01-02", exercises: [{ name: "Back Squat", sets: [] }] }])).toBe("");
  });
});

describe("recovery ignores exercises that were never logged", () => {
  const today = todayStr();
  const workouts = [{ date: today, exercises: [
    { name: "Barbell Bench Press", sets: [{ weight: 60, reps: 8 }] },
    { name: "Back Squat", sets: [{ weight: 0, reps: 0 }] },
  ] }];
  it("muscleRecovery marks chest but not legs", () => {
    const s = muscleRecovery(workouts);
    expect(s.chest.level).toBe("rest");
    expect(s.legs.level).toBe("ready");
    expect(s.chest.recentSets).toBe(1);
  });
  it("muscleReadiness leaves the quads untouched", () => {
    const s = muscleReadiness(workouts);
    expect(s.quads.lastDate).toBeNull();
  });
});

describe("cleanOffBrand", () => {
  it("turns taxonomy tags into readable brand names", () => {
    expect(cleanOffBrand("xx:sanitarium")).toBe("Sanitarium");
    expect(cleanOffBrand("en:uncle-tobys")).toBe("Uncle Tobys");
  });
  it("leaves normal brand text alone", () => {
    expect(cleanOffBrand("Sanitarium")).toBe("Sanitarium");
    expect(cleanOffBrand("  ")).toBeNull();
  });
});
