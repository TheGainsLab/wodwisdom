/**
 * recompute-kilo-benchmarks — correct the stored benchmarks that were worked
 * out on kilos read as pounds (stage 4d-4; kilo-benchmark-recompute.ts).
 *
 * Body: { mode: "status" }                    counts and the before-and-after list; writes nothing
 *       { mode: "preview", limit?: number }   works out up to `limit` (default 40) of those not yet
 *                                             previewed and keeps each result beside its block.
 *                                             The benchmark in use is not touched. Call again
 *                                             until `to_preview` is 0.
 *       { mode: "control", limit?: number }   works out again up to `limit` (default 10) benchmarks of
 *                                             POUND members, which were right all along, and says
 *                                             whether each comes out the same. Proof that this
 *                                             tool reproduces a stored benchmark. Writes nothing.
 *       { mode: "apply" }                     replaces each benchmark with its previewed one,
 *                                             keeping the old one. No call to the service.
 *       { mode: "undo" }                      puts every kept benchmark back.
 *
 * One call to the power service per block previewed or used as a control;
 * none in any other mode.
 *
 * Auth (either): X-Cron-Key = LIFECYCLE_CRON_KEY, or a service key of this
 * project as the bearer (the "service_role" key or a "secret" key). It is a one-off owner's tool; no member can call it.
 *
 * Deploy: supabase functions deploy recompute-kilo-benchmarks --no-verify-jwt
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { requireCronKey } from "../_shared/cron-auth.ts";
import { pullKiloBenchmarkRows } from "../_shared/member-record.ts";
import { rowToMovement } from "../_shared/block-edit.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "../_shared/v3-workout-prose.ts";
import { computeBlockBenchmarkExplained } from "../_shared/compute-block-benchmark.ts";
import { normalizeGender } from "../_shared/metcon-workcalc.ts";
import { beforeAfterLine, isControl, recomputeState, scoredOnKilosAsPounds } from "../_shared/kilo-benchmark-recompute.ts";
import type { BlockPrescription } from "../_shared/v2-output-schema.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CRON_KEY = Deno.env.get("LIFECYCLE_CRON_KEY");

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body, null, 1), { status, headers: { ...cors, "Content-Type": "application/json" } });

  try {
    const supa = createClient(SUPABASE_URL, SERVICE_KEY);
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    let allowed = requireCronKey(req, CRON_KEY) === null || (token.length > 0 && token === SERVICE_KEY);
    // The project can hold more than one service key (the older "service_role"
    // one and a newer "secret" one), so a key that is not this function's own
    // is tried against the database's admin interface: only a service key can
    // list users. Nothing is changed by the check.
    if (!allowed && token.length > 0) {
      try {
        const probe = createClient(SUPABASE_URL, token, { auth: { persistSession: false, autoRefreshToken: false } });
        const { error } = await probe.auth.admin.listUsers({ page: 1, perPage: 1 });
        allowed = !error;
      } catch {
        allowed = false;
      }
    }
    if (!allowed) return json({ error: "Not allowed" }, 403);

    const body = await req.json().catch(() => ({})) as { mode?: unknown; limit?: unknown };
    const mode = body.mode;
    if (mode !== "status" && mode !== "preview" && mode !== "control" && mode !== "apply" && mode !== "undo" && mode !== "requeue") return json({ error: "mode must be status, preview, control, requeue, apply or undo" }, 400);

    const every = (await pullKiloBenchmarkRows(supa, BLOCK_COLUMNS, MOVEMENT_COLUMNS)).blocks;
    const rows = every.filter(scoredOnKilosAsPounds);
    const prescriptionOf = (r: (typeof every)[number]): BlockPrescription => {
      const b = r.block;
      return {
        block_type: b.block_type,
        ...(b.block_label != null ? { block_label: b.block_label } : {}),
        ...(b.block_scheme != null ? { block_scheme: b.block_scheme } : {}),
        ...(b.scheme_format != null ? { scheme_format: b.scheme_format } : {}),
        ...(b.time_cap_seconds != null ? { time_cap_seconds: b.time_cap_seconds } : {}),
        movements: r.movements.map(rowToMovement),
      } as BlockPrescription;
    };
    const unitsOf = (r: (typeof every)[number]) => (r.units === "kg" ? "kg" as const : r.units === "lbs" ? "lbs" as const : null);

    if (mode === "control") {
      const limit = typeof body.limit === "number" && body.limit > 0 ? Math.min(Math.floor(body.limit), 20) : 10;
      // Pound members' weighted metcons, in live programs, whose stored
      // benchmark was made on the newest version of the service's reference
      // data. The service answers with today's data, so only those can be
      // expected to come out the same (2026-12-17: the first control compared
      // against older versions and every score differed).
      const versionOf = (r: (typeof every)[number]) => (r.block.expected_benchmark as { calc_version?: string } | null)?.calc_version ?? null;
      const candidates = every.filter((r) => isControl(r) && versionOf(r) != null);
      const newest = candidates.map((r) => versionOf(r) as string).sort().pop() ?? null;
      const controls = candidates.filter((r) => versionOf(r) === newest).sort((a, b) => String(a.block.id).localeCompare(String(b.block.id))).slice(0, limit);
      const out: Array<{ block_id: string; stored: string | null; again: string | null; same: boolean; stored_version: string | null; again_version: string | null; stored_joules: number | null; again_joules: number | null; reason: string | null }> = [];
      let cursor = 0;
      const worker = async () => {
        while (cursor < controls.length) {
          const r = controls[cursor++];
          const { bench, reason } = await computeBlockBenchmarkExplained(prescriptionOf(r), normalizeGender(r.gender), { units: unitsOf(r) });
          const stored = r.block.expected_benchmark?.median_score ?? null;
          const again = bench?.median_score ?? null;
          out.push({
            block_id: r.block.id, stored, again, same: stored != null && stored === again,
            stored_version: versionOf(r), again_version: bench?.calc_version ?? null,
            stored_joules: (r.block.expected_benchmark as { joules?: number } | null)?.joules ?? null, again_joules: bench?.joules ?? null,
            reason: bench ? null : (reason ?? "unknown"),
          });
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      return json({ newest_version: newest, available: candidates.filter((r) => versionOf(r) === newest).length, service_calls: out.length, same: out.filter((o) => o.same).length, different: out.filter((o) => !o.same).length, blocks: out });
    }
    const count = (list: typeof rows) => {
      const c = { affected: list.length, to_preview: 0, previewed: 0, preview_failed: 0, applied: 0 };
      for (const r of list) c[recomputeState(r)]++;
      return c;
    };

    if (mode === "status") return json({ ...count(rows), blocks: rows.map(beforeAfterLine) });

    // A refusal that says nothing about the block itself: the platform's limit
    // on calls from one run, a timeout, the network. Never stored as a failure.
    const notTheBlock = (reason: string | null | undefined) =>
      reason === "work_calc_platform_rate_limited" || reason === "work_calc_timeout" || reason === "work_calc_network" || /^work_calc_http_(429|5\d\d)$/.test(reason ?? "");

    if (mode === "requeue") {
      // Put failed previews back in the queue: by default only those refused
      // for a reason that is not about the block; with all:true, every one
      // (after a fix).
      const all = (body as { all?: unknown }).all === true;
      const back = rows.filter((r) => recomputeState(r) === "preview_failed" && (all || notTheBlock(r.block.expected_benchmark_proposed?.reason)));
      for (const r of back) {
        const { error } = await supa.from("program_blocks_v2").update({ expected_benchmark_proposed: null }).eq("id", r.block.id);
        if (error) throw new Error(`block ${r.block.id}: ${error.message}`);
        r.block.expected_benchmark_proposed = null;
      }
      return json({ requeued: back.length, ...count(rows) });
    }

    if (mode === "preview") {
      // One at a time, a small batch a run: the platform limits how many
      // calls one run may make, and once tripped refuses the rest of that run
      // (2026-12-17: 9 of the first 40 were refused that way).
      const limit = typeof body.limit === "number" && body.limit > 0 ? Math.min(Math.floor(body.limit), 40) : 12;
      const todo = rows.filter((r) => recomputeState(r) === "to_preview").slice(0, limit);
      const done: Array<ReturnType<typeof beforeAfterLine>> = [];
      let stopped: string | null = null;
      for (const r of todo) {
        const b = r.block;
        const units = unitsOf(r);
        const { bench, reason, detail } = await computeBlockBenchmarkExplained(prescriptionOf(r), normalizeGender(r.gender), { units });
        if (!bench && notTheBlock(reason)) {
          stopped = reason ?? null;
          break;
        }
        const proposed = { bench, reason: bench ? null : (reason ?? "unknown"), ...(detail ? { detail } : {}), units, computed_at: new Date().toISOString(), applied_at: null };
        const { error } = await supa.from("program_blocks_v2").update({ expected_benchmark_proposed: proposed }).eq("id", b.id);
        if (error) throw new Error(`block ${b.id}: ${error.message}`);
        b.expected_benchmark_proposed = proposed;
        done.push(beforeAfterLine(r));
      }
      return json({ service_calls: done.length + (stopped ? 1 : 0), stopped_early: stopped, ...count(rows), blocks: done });
    }

    if (mode === "apply") {
      const ready = rows.filter((r) => recomputeState(r) === "previewed");
      const at = new Date().toISOString();
      for (const r of ready) {
        const p = r.block.expected_benchmark_proposed;
        const { error } = await supa.from("program_blocks_v2").update({
          expected_benchmark: p.bench,
          expected_benchmark_before: r.block.expected_benchmark,
          expected_benchmark_proposed: { ...p, applied_at: at },
        }).eq("id", r.block.id);
        if (error) throw new Error(`block ${r.block.id}: ${error.message}`);
        r.block.expected_benchmark_before = r.block.expected_benchmark;
        r.block.expected_benchmark = p.bench;
        r.block.expected_benchmark_proposed = { ...p, applied_at: at };
      }
      return json({ replaced: ready.length, ...count(rows) });
    }

    // undo
    const applied = rows.filter((r) => recomputeState(r) === "applied" && r.block.expected_benchmark_before);
    for (const r of applied) {
      const p = r.block.expected_benchmark_proposed;
      const { error } = await supa.from("program_blocks_v2").update({
        expected_benchmark: r.block.expected_benchmark_before,
        expected_benchmark_before: null,
        expected_benchmark_proposed: { ...p, applied_at: null },
      }).eq("id", r.block.id);
      if (error) throw new Error(`block ${r.block.id}: ${error.message}`);
      r.block.expected_benchmark = r.block.expected_benchmark_before;
      r.block.expected_benchmark_before = null;
      r.block.expected_benchmark_proposed = { ...p, applied_at: null };
    }
    return json({ put_back: applied.length, ...count(rows) });
  } catch (e) {
    console.error("recompute-kilo-benchmarks error:", e);
    return json({ error: (e as Error).message }, 500);
  }
});
