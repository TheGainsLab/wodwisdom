/**
 * training-lifts — the Training Log's Strength, Accessory, Skills and Cardio
 * tabs, worked out on the server (stages 4c-3 and 4c-4).
 *
 * Body: { want: "strength" | "accessory" | "skills", window: "d30" | "d90" | "d180" | "all" }
 *    or { want: "cardio" } or { want: "metcons" }
 *
 * "strength" returns StrengthAnswer (training-strength-answer.ts): the volume
 * and top-set bars across the lift cards, and each card's days, sets, reps,
 * best set, charts and ledger.
 * "accessory" returns AccessoryAnswer (training-accessory-answer.ts): one
 * card per movement with its days, sets, reps, best set, trend and ledger.
 * "skills" returns SkillsAnswer (training-skills-answer.ts): the reps and
 * hold bars across the skill cards, and each card's days, sets, volume, best,
 * ratings, chart and ledger.
 * These three are for the window counted back from the member's own date.
 * "cardio" returns CardioAnswer: the saved cardio blocks by machine.
 * "metcons" returns MetconsAnswer (training-metcons-answer.ts): every logged
 * metcon with its counts, power, grid, heat map and history, and whether a
 * bodyweight is on file.
 *
 * The page used to work these out in the browser from the newest 200 logs,
 * with its own estimated one-rep max formula.
 *
 * Reads only; writes nothing.
 *
 * Deploy: supabase functions deploy training-lifts --no-verify-jwt
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { loadMemberProfile, pullCardioRows, pullLiftRows, pullMetconRows, pullMemberTimezone } from "../_shared/member-record.ts";
import { memberDay } from "../_shared/account-status.ts";
import { LIFT_WINDOWS, type LiftWindow, strengthAnswer } from "../_shared/training-strength-answer.ts";
import { accessoryAnswer } from "../_shared/training-accessory-answer.ts";
import { cardioAnswer, skillsAnswer } from "../_shared/training-skills-answer.ts";
import { metconsAnswer, powerNotice } from "../_shared/training-metcons-answer.ts";
import { normalizeGender } from "../_shared/metcon-workcalc.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Unauthorized" }, 401);
    const supa = createClient(SUPABASE_URL, SERVICE_KEY);
    const { data: { user }, error: authErr } = await supa.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
    if (authErr || !user) return json({ error: "Unauthorized" }, 401);

    const body = await req.json().catch(() => ({})) as { want?: unknown; window?: unknown };
    if (body.want === "cardio") return json(cardioAnswer(await pullCardioRows(supa, user.id)));
    if (body.want === "metcons") {
      const [rows, profile] = await Promise.all([pullMetconRows(supa, user.id), loadMemberProfile(supa, user.id)]);
      // A profile that cannot be read is a failed answer, not "no bodyweight".
      if (profile.status === "failed") throw new Error("profile could not be read");
      const bw = Number(profile.data?.bodyweight);
      const bodyweight = Number.isFinite(bw) && bw > 0;
      const gender = normalizeGender(profile.data?.gender ?? null) != null;
      return json({ ...metconsAnswer(rows), bodyweight_on_file: bodyweight, power_notice: powerNotice({ bodyweight, gender }) });
    }
    if (body.want !== "strength" && body.want !== "accessory" && body.want !== "skills") return json({ error: "Missing want" }, 400);
    if (!LIFT_WINDOWS.includes(body.window as LiftWindow)) return json({ error: "Missing window" }, 400);

    if (body.want === "skills") {
      const [rows, profile, zone] = await Promise.all([pullLiftRows(supa, user.id, "skills"), loadMemberProfile(supa, user.id), pullMemberTimezone(supa, user.id)]);
      // A profile that cannot be read is a failed answer, not a card without its ratings.
      if (profile.status === "failed") throw new Error("profile could not be read");
      if (!zone.ok) throw new Error(`timezone: ${zone.error}`);
      const ratings: Record<string, string> = {};
      const stored = profile.data?.skills;
      if (stored && typeof stored === "object") {
        for (const [k, v] of Object.entries(stored as Record<string, unknown>)) if (typeof v === "string" && v.length > 0) ratings[k] = v;
      }
      return json(skillsAnswer({ ...rows, ratings, window: body.window as LiftWindow, today: memberDay(zone.timezone).date }));
    }

    if (body.want === "accessory") {
      const [rows, zone] = await Promise.all([pullLiftRows(supa, user.id, "accessory"), pullMemberTimezone(supa, user.id)]);
      if (!zone.ok) throw new Error(`timezone: ${zone.error}`);
      return json(accessoryAnswer({ ...rows, window: body.window as LiftWindow, today: memberDay(zone.timezone).date }));
    }

    const [rows, profile, zone] = await Promise.all([
      pullLiftRows(supa, user.id, "strength"),
      loadMemberProfile(supa, user.id),
      pullMemberTimezone(supa, user.id),
    ]);
    // A profile or a zone that cannot be read is a failed answer: not a card
    // without its one-rep max, and not another zone's date.
    if (profile.status === "failed") throw new Error("profile could not be read");
    if (!zone.ok) throw new Error(`timezone: ${zone.error}`);

    const lifts: Record<string, number> = {};
    const stored = profile.data?.lifts;
    if (stored && typeof stored === "object") {
      for (const [k, v] of Object.entries(stored as Record<string, unknown>)) {
        const n = typeof v === "number" ? v : parseFloat(String(v));
        if (Number.isFinite(n) && n > 0) lifts[k] = n;
      }
    }
    return json(strengthAnswer({
      ...rows,
      lifts,
      unit: profile.data?.units === "kg" ? "kg" : "lb",
      window: body.window as LiftWindow,
      today: memberDay(zone.timezone).date,
    }));
  } catch (e) {
    console.error("training-lifts error:", e);
    return json({ error: (e as Error).message }, 500);
  }
});
