/**
 * Which stored benchmarks were worked out on kilos read as pounds, and how
 * one is corrected (stage 4d-4).
 *
 * Until 17 December 2026 a written weight went to the power service as
 * pounds whatever its unit, so a kilo member's weighted metcon was scored on
 * less than half its load. New benchmarks are right (4d-3). This is the list
 * of the old ones, and the three steps that correct them:
 *
 *   preview  works each one out again on the real load and keeps the result
 *            beside the block. The benchmark in use is not touched.
 *   apply    replaces the benchmark with the previewed one, keeping the old
 *            one so it can be put back. A block whose preview produced no
 *            benchmark is left as it is.
 *   undo     puts the kept benchmark back.
 *
 * Pure: no database, no service.
 */

export interface StoredBenchmarkBlock {
  // deno-lint-ignore no-explicit-any
  block: { id: string; expected_benchmark?: any; expected_benchmark_proposed?: any; expected_benchmark_before?: any };
  units: string | null;
  movements: ReadonlyArray<{ weight?: number | string | null; weight_unit?: string | null }>;
}

const computed = (b: unknown): boolean => !!b && typeof b === "object" && (b as { compute_status?: unknown }).compute_status === "computed";

/** True when the block's stored benchmark was worked out on a kilo weight
 *  sent as pounds: it has a computed benchmark and a weighted movement that
 *  is in kilos (written so, or written with no unit for a kilo member). */
export function scoredOnKilosAsPounds(row: StoredBenchmarkBlock): boolean {
  const original = row.block.expected_benchmark_before ?? row.block.expected_benchmark;
  if (!computed(original)) return false;
  return row.movements.some((m) => {
    const w = Number(m.weight);
    if (!(w > 0)) return false;
    return (m.weight_unit ?? row.units) === "kg";
  });
}

/** A block fit to prove the tool on: a pound member's weighted metcon with a
 *  computed benchmark, never touched by this tool, in a live program. Its
 *  benchmark was right all along, so working it out again must give the same. */
export function isControl(row: StoredBenchmarkBlock & { archived?: boolean; gender?: string | null }): boolean {
  if (row.archived || !row.gender || row.units !== "lbs") return false;
  if (!computed(row.block.expected_benchmark) || row.block.expected_benchmark_before || row.block.expected_benchmark_proposed) return false;
  const weighted = row.movements.filter((m) => Number(m.weight) > 0);
  return weighted.length > 0 && weighted.every((m) => (m.weight_unit ?? row.units) === "lbs");
}

export type RecomputeState = "to_preview" | "previewed" | "preview_failed" | "applied";

/** Where one affected block stands. */
export function recomputeState(row: StoredBenchmarkBlock): RecomputeState {
  const p = row.block.expected_benchmark_proposed;
  if (!p || typeof p !== "object") return "to_preview";
  if (p.applied_at) return "applied";
  return computed(p.bench) ? "previewed" : "preview_failed";
}

/** One line of the before-and-after, for the person approving. */
export function beforeAfterLine(row: StoredBenchmarkBlock): { block_id: string; state: RecomputeState; before: string | null; after: string | null; reason: string | null } {
  const before = row.block.expected_benchmark_before ?? row.block.expected_benchmark;
  const p = row.block.expected_benchmark_proposed;
  return {
    block_id: row.block.id,
    state: recomputeState(row),
    before: before?.median_score ?? null,
    after: p?.bench?.median_score ?? null,
    reason: p && !computed(p.bench) ? (p.reason ?? "unknown") : null,
  };
}
