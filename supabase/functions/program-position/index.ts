/**
 * program-position — where the member stands in a program, finished
 * (stage 4a).
 *
 * Body: { program_id?: string, day_id?: string }
 *   program_id  the program to answer for (the program page);
 *   day_id      a day of the program to answer for (the day page);
 *   neither     the member's newest program that is committed and not
 *               archived (Home).
 * Returns { position: PositionAnswer | null }  (program-position-answer.ts)
 *   null = the member has no such program.
 *
 * Reads only; writes nothing.
 *
 * Deploy: supabase functions deploy program-position --no-verify-jwt
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import {
  featuresInForce,
  pullAccount,
  pullCoachNotes,
  pullDayOutline,
  pullDayProgramId,
  pullJobInFlight,
  pullMonthStarts,
  pullPositionDays,
  pullPositionLogs,
  pullPositionProgram,
  pullProfileRow,
  pullSavedBlockCounts,
  pullWrittenBlockKinds,
} from "../_shared/member-record.ts";
import { nextDayOf, positionAnswer, trainedDays } from "../_shared/program-position-answer.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

/** A job that has not been heard from in this long is not running (the same
 *  window the server's own one-job-at-a-time guard uses). */
const JOB_QUIET_MS = 30 * 60 * 1000;
const TRAINED_STATUSES = ["in_progress", "completed"];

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

    const body = await req.json().catch(() => ({})) as { program_id?: unknown; day_id?: unknown };
    let programId = typeof body.program_id === "string" && body.program_id !== "" ? body.program_id : null;
    if (!programId && typeof body.day_id === "string" && body.day_id !== "") {
      programId = await pullDayProgramId(supa, body.day_id);
      if (!programId) return json({ position: null });
    }
    const program = await pullPositionProgram(supa, user.id, programId);
    if (!program) return json({ position: null });

    const now = new Date();
    const [days, monthStarts, job, allNotes, account, profile] = await Promise.all([
      pullPositionDays(supa, program.id),
      pullMonthStarts(supa, program.id),
      program.archived_at ? Promise.resolve(null) : pullJobInFlight(supa, user.id, new Date(now.getTime() - JOB_QUIET_MS).toISOString()),
      pullCoachNotes(supa, user.id, 1000),
      // Who reads a note: their Engine access and whether AI Sequencing is on.
      pullAccount(supa, user.id),
      pullProfileRow(supa, user.id),
    ]);
    const noteReaders = {
      hasEngine: (account.person as { role?: string | null } | null)?.role === "admin" || featuresInForce(account, now).has("engine"),
      aiSequencing: profile?.engine_ai_sequencing === true,
    };
    const logs = await pullPositionLogs(supa, user.id, days.map((d) => d.id));
    const isV3 = program.program_version === "v3";
    const inProgressDays = [...new Set(logs.filter((l) => l.status === "in_progress" && l.source_id).map((l) => l.source_id as string))];
    const [savedBlocks, writtenBlocks] = await Promise.all([
      pullSavedBlockCounts(supa, logs.filter((l) => l.source_id && TRAINED_STATUSES.includes(l.status ?? "")).map((l) => l.id)),
      isV3 ? pullWrittenBlockKinds(supa, inProgressDays) : Promise.resolve([]),
    ]);
    // The next day's blocks, for its one-line summary.
    const next = nextDayOf(days, trainedDays(logs, savedBlocks, { proseCounts: !isV3 }));
    const outline = next && isV3 ? await pullDayOutline(supa, next.id) : [];

    return json({
      position: positionAnswer({
        program,
        days,
        logs,
        savedBlocks,
        writtenBlocks,
        monthStarts,
        job,
        notes: allNotes,
        noteReaders,
        nextBlocks: () => outline,
        now,
      }),
    });
  } catch (e) {
    console.error("program-position error:", e);
    return json({ error: (e as Error).message }, 500);
  }
});
