/**
 * THEIR PACES: every pace that follows from a conditioning benchmark on the
 * member's profile, worked out here and nowhere else, so a writer or the
 * Coach quotes a pace and never divides one out (owner, 2026-12-19, D98:
 * paces come from the server the same way loads do).
 *
 * A run benchmark gives its pace per 400 m, per kilometre and per mile; a row
 * benchmark its split per 500 m; the 10-minute bike test its calories per
 * minute. Each is the AVERAGE pace of that benchmark: the benchmark's time
 * divided by its distance, nothing predicted from it.
 *
 * A benchmark is read only when it is saved as minutes:seconds (or as a
 * number of calories). Anything else ("32", "8.45", "?") is said as saved and
 * no pace is worked out from it: whether "8.45" is 8:45 or 8.45 minutes is
 * not ours to decide.
 *
 * Pure. "" when no benchmark is on file.
 */
export const PACES_TITLE =
  "THEIR PACES (worked out by the app from the conditioning benchmarks on their profile; each is the average pace of that benchmark)";

const MILE_M = 1609.344;

/** "m:ss" or "h:mm:ss" → seconds; null for anything else. */
export function benchmarkSeconds(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = v.trim().match(/^(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)$/);
  if (!m) return null;
  const s = (m[1] ? Number(m[1]) * 3600 : 0) + Number(m[2]) * 60 + Number(m[3]);
  return s > 0 ? s : null;
}

/** Seconds → "m:ss", to the nearest second. */
export function clock(seconds: number): string {
  const t = Math.round(seconds);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}
/** Seconds → "m:ss.t", to the nearest tenth: a rowing split is read in tenths. */
function clockTenths(seconds: number): string {
  const t = Math.round(seconds * 10);
  const whole = Math.floor(t / 10);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}.${t % 10}`;
}

const RUNS: Array<[string, string, number]> = [["1_mile_run", "1 mile run", MILE_M], ["5k_run", "5k run", 5000]];
const ROWS: Array<[string, string, number]> = [["1k_row", "1k row", 1000], ["2k_row", "2k row", 2000], ["5k_row", "5k row", 5000]];

export function pacesText(profile: { conditioning?: Record<string, unknown> | null } | null | undefined): string {
  const c = profile?.conditioning ?? null;
  if (!c) return "";
  const lines: string[] = [];
  const saved = (k: string) => (c[k] === "" || c[k] == null ? null : c[k]);
  const unread = (label: string, v: unknown) => `${label} (saved as ${JSON.stringify(v)}): not saved as minutes:seconds, so no pace is worked out from it.`;
  for (const [key, label, metres] of RUNS) {
    const v = saved(key);
    if (v == null) continue;
    const s = benchmarkSeconds(v);
    lines.push(s == null ? unread(label, v) : `${label} ${v}: ${clock((s * 400) / metres)} per 400 m, ${clock((s * 1000) / metres)} per km, ${clock((s * MILE_M) / metres)} per mile`);
  }
  for (const [key, label, metres] of ROWS) {
    const v = saved(key);
    if (v == null) continue;
    const s = benchmarkSeconds(v);
    lines.push(s == null ? unread(label, v) : `${label} ${v}: ${clockTenths((s * 500) / metres)} per 500 m`);
  }
  const ten = saved("10min_bike_cals");
  if (ten != null) {
    lines.push(typeof ten === "number" && Number.isFinite(ten) && ten > 0
      ? `10 min bike ${ten} cal: ${Math.round(ten) / 10} cal per minute`
      : `10 min bike (saved as ${JSON.stringify(ten)}): not a number of calories above 0, so no pace is worked out from it.`);
  }
  const one = saved("1min_bike_cals");
  if (one != null) {
    lines.push(typeof one === "number" && Number.isFinite(one) && one > 0
      ? `1 min bike ${one} cal: that is the figure for one minute all out`
      : `1 min bike (saved as ${JSON.stringify(one)}): not a number of calories above 0.`);
  }
  return lines.join("\n");
}
