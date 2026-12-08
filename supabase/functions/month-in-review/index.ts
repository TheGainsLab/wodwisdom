/**
 * month-in-review — a member's finished months in review, code only
 * (founder, 2026-12-08). No AI reads or writes any of it and nothing is
 * saved: each call counts from the member's own logs as they are now.
 *
 * Body:
 *   {}                                   → { program: [...], engine: [...] }
 *     the finished months that have a review (program-review.ts and
 *     engine-review.ts say when a month is finished).
 *   { kind: "program", month: 2 }        → { review }   (program-review.ts)
 *   { kind: "engine",  month: 1 }        → { review }   (engine-review.ts)
 *     404 when that month is not finished.
 *
 * The signed-in member's own months only. Reads only.
 *
 * Deploy: supabase functions deploy month-in-review
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { loadEngineReview, loadEngineReviewList } from "../_shared/engine-review.ts";
import { loadProgramReview, loadProgramReviewList } from "../_shared/program-review.ts";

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

    const body = await req.json().catch(() => ({})) as { kind?: string; month?: number };
    if (body.kind == null) {
      const [program, engine] = await Promise.all([loadProgramReviewList(supa, user.id), loadEngineReviewList(supa, user.id)]);
      return json({ program, engine });
    }
    if ((body.kind !== "program" && body.kind !== "engine") || !Number.isInteger(body.month) || (body.month as number) < 1) {
      return json({ error: 'a review needs "kind" ("program" or "engine") and "month"' }, 400);
    }
    const review = body.kind === "program"
      ? await loadProgramReview(supa, user.id, body.month as number)
      : await loadEngineReview(supa, user.id, body.month as number);
    if (!review) return json({ error: "that month is not finished" }, 404);
    return json({ review });
  } catch (e) {
    console.error("[month-in-review]", e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
