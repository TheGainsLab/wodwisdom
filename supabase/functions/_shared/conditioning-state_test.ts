/**
 * What the sequencer is told beside its curve: days since the last session
 * and how many sessions were done lately. Run with:
 *   deno test supabase/functions/_shared/conditioning-state_test.ts
 */

import { assert, assertEquals } from "jsr:@std/assert";

import { formatSequencerSignals } from "./conditioning-state.ts";

// ── Drift guard — the column-name fence ─────────────────────────────────
// Production's column is last_5_ratios; the repo once said last_4_ratios and
// every read 400'd SILENTLY for months (pace multiplier pinned at 1.0, the
// sequencer's diagnosis blind). This test greps the actual reader sources so
// the name can never quietly fork again: if the schema evolves, this test,
// the readers, and a migration must all move together.
Deno.test("drift guard: no reader references the retired last_4_ratios column", async () => {
  const readers = [
    "./supabase/functions/_shared/engine-section.ts",
    "./src/lib/engineService.ts",
  ];
  // Test cwd may be repo root or supabase/functions — resolve from either.
  for (const rel of readers) {
    let src: string | null = null;
    for (const prefix of ["", "../../"]) {
      try {
        src = await Deno.readTextFile(prefix + rel);
        break;
      } catch { /* try next prefix */ }
    }
    if (src === null) throw new Error(`drift guard could not read ${rel}`);
    assert(!src.includes("last_4_ratios"), `${rel} references retired column last_4_ratios`);
    // The app reads the list; the member's text reads only the average made from it.
    if (rel.endsWith("engineService.ts")) assert(src.includes("last_5_ratios"), `${rel} must read the production column last_5_ratios`);
  }
});

Deno.test("sequencer signals: days since the last session, and sessions in the last 28 and 90 days beside the cadence", () => {
  const now = new Date("2026-11-17T00:00:00Z");
  const day = (n: number) => ({ date: new Date(now.getTime() - n * 86400000).toISOString().slice(0, 10) });
  const text = formatSequencerSignals({ sessions: [day(2), day(5), day(9), day(40)], now, daysPerWeek: 3 });
  assertEquals(text, "Days since last completed session: 2.\nAdherence: 3 sessions in the last 28 days (the program's cadence implies 12); 4 in the last 90.");
  // No cadence known: the counts alone.
  assertEquals(formatSequencerSignals({ sessions: [day(2)], now }), "Days since last completed session: 2.\nAdherence: 1 sessions in the last 28 days; 1 in the last 90.");
  assert(!text.includes("ratio") && !text.includes("Calibration"));
  assertEquals(formatSequencerSignals({ sessions: [], now }), "");
});
