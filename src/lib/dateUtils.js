export function dayOfYear(d) {
  const start = new Date(d.getFullYear(), 0, 0);
  const diff = d - start;
  return Math.floor(diff / 86400000);
}
// Calendar dates are the person's LOCAL date as YYYY-MM-DD. They used to come from
// toISOString() (UTC), which for an Australian user (UTC+10/11) put anything logged before
// 10-11am on the previous day and reset "today" mid-morning.
export function localIso(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
// Parses a YYYY-MM-DD string as local midnight. `new Date("2027-01-02")` is UTC midnight, which
// is the previous evening in the Americas and would shift the day when read back locally.
export function parseIsoDate(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
}
export function todayStr() {
  return localIso();
}
export function yesterdayStr() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return localIso(d);
}
export function fmtDate(iso) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
export function uid() {
  return Math.random().toString(36).slice(2, 10);
}

export function fmtRelativeDate(iso) {
  if (!iso) return null;
  const days = Math.round((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
