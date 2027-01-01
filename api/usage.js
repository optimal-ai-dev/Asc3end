// Vercel serverless function. Deployed at /api/usage — returns how many of this calendar month's
// free Coach/Meals Near You uses this signed-in user has left. This is a standing monthly
// allowance on the Free plan, not a trial — it resets automatically every month (see
// lib/monthlyUsage.js). Read-only from the frontend's perspective; the actual counting/
// enforcement happens server-side in api/claude.js.

import { supabaseAdmin } from "../lib/supabaseAdmin.js";
import { currentMonthKey } from "../lib/monthlyUsage.js";
import { isAdminUser, isPremiumUser } from "../lib/adminAccess.js";

const METERED_FEATURES = ["coach", "meals", "label", "scanner"];

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) {
    return res.status(401).json({ error: "Sign in required." });
  }
  const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token);
  if (authError || !user) {
    return res.status(401).json({ error: "Sign in required." });
  }

  const { data: rows, error } = await supabaseAdmin
    .from("feature_usage_monthly")
    .select("feature, count")
    .eq("user_id", user.id)
    .eq("month", currentMonthKey())
    .in("feature", METERED_FEATURES);
  // This is a read-only status display — the real enforcement is in api/claude.js, which fails
  // closed on the same query. Degrading to a 0/0 display on error is acceptable here (worst case
  // the UI shows a stale "5 remaining" that api/claude.js would still correctly refuse), but it's
  // still logged so a persistent failure doesn't go unnoticed.
  if (error) console.error("usage lookup failed", { userId: user.id, code: error.code, message: error.message });

  const usage = { coach: 0, meals: 0 };
  for (const row of rows || []) usage[row.feature] = row.count;

  // `owner` tells the client to show Asc3end+ for an ADMIN_EMAILS account. It only changes what
  // the UI displays; api/claude.js makes the same check itself before serving anything.
  // `complimentary` is the same for a PREMIUM_EMAILS member, so the app labels it differently.
  if (isAdminUser(user)) usage.owner = true;
  else if (isPremiumUser(user)) usage.complimentary = true;

  res.status(200).json(usage);
}
