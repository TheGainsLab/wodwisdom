// The small account saves are made by the server (stage 7d).
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ACCOUNT_WORDS as W, knownTimezone, saveAccountSetting } from "./account-settings.ts";

type Row = Record<string, unknown>;
function db(tables: Record<string, Row[]>, failOn?: string) {
  const writes: string[] = [];
  let n = 0;
  const from = (table: string) => {
    let kind = "select"; let payload: Row | null = null; let one = false; let key = "id";
    const filters: Array<(r: Row) => boolean> = [];
    const q: Record<string, unknown> = {};
    Object.assign(q, {
      select: () => q,
      maybeSingle: () => { one = true; return q; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return q; },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      insert: (p: Row) => { kind = "insert"; payload = p; return q; },
      update: (p: Row) => { kind = "update"; payload = p; return q; },
      upsert: (p: Row, o: { onConflict: string }) => { kind = "upsert"; payload = p; key = o.onConflict; return q; },
      delete: () => { kind = "delete"; return q; },
      then: (resolve: (v: unknown) => unknown) => {
        const rows = tables[table] ?? (tables[table] = []);
        const match = (r: Row) => filters.every((f) => f(r));
        const label = `${kind} ${table}`;
        if (failOn === label) return Promise.resolve({ data: null, error: { message: "boom" } }).then(resolve);
        let data: unknown = null;
        if (kind === "select") { const hit = rows.filter(match); data = one ? (hit[0] ?? null) : hit; }
        if (kind === "insert") { rows.push({ id: `${table}-${++n}`, ...payload }); writes.push(label); }
        if (kind === "update") { const hit = rows.filter(match); hit.forEach((r) => Object.assign(r, payload)); writes.push(`${label} x${hit.length}`); }
        if (kind === "upsert") {
          const cols = key.split(",");
          const have = rows.find((r) => cols.every((c) => r[c] === payload![c]));
          if (have) Object.assign(have, payload); else rows.push({ id: `${table}-${++n}`, ...payload });
          writes.push(`${label} ${have ? "changed" : "added"}`);
        }
        if (kind === "delete") { const hit = rows.filter(match); tables[table] = rows.filter((r) => !match(r)); data = hit; writes.push(`${label} x${hit.length}`); }
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    });
    return q;
  };
  // deno-lint-ignore no-explicit-any
  return { supa: { from } as any, writes, tables };
}
const ID = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const [MINE, THEIRS, MARK] = [1, 2, 3].map(ID);
const NOW = new Date("2026-12-18T19:30:00.000Z");
const world = () => ({
  profiles: [{ id: "u", timezone: "UTC", full_name: "Old", leaderboard_anonymous: false, welcome_seen_at: null }, { id: "them", timezone: "UTC", full_name: "Them" }],
  athlete_profiles: [] as Row[],
  chat_messages: [{ id: MINE, user_id: "u" }, { id: THEIRS, user_id: "them" }],
  bookmarks: [] as Row[],
  chat_message_ratings: [] as Row[],
});
const save = (d: ReturnType<typeof db>, body: Row, user = "u") => saveAccountSetting(d.supa, user, body, NOW);

Deno.test("a time zone must be one the clock knows", () => {
  assertEquals([knownTimezone("America/Denver"), knownTimezone("UTC"), knownTimezone("Mars/Olympus"), knownTimezone(""), knownTimezone(7)], [true, true, false, false, false]);
});

Deno.test("the device's time zone is saved on the member's own row, and only when it differs", async () => {
  const d = db(world());
  assertEquals((await save(d, { action: "timezone", timezone: "America/Denver" })).body, { ok: true });
  assertEquals((await save(d, { action: "timezone", timezone: "America/Denver" })).body, { ok: true });
  assertEquals((await save(d, { action: "timezone", timezone: "Mars/Olympus" })).body.error, W.timezone);
  assertEquals(d.tables.profiles.map((p) => p.timezone), ["America/Denver", "UTC"]);
  // Each save also sets the mark that the app saved the zone, once (D116): the
  // column's own "UTC" does not count as a zone until it is set.
  assertEquals(d.writes, ["update profiles x1", "update profiles x1", "update profiles x0", "update profiles x0"]);
  assert(typeof d.tables.profiles[0].timezone_set_at === "string" && d.tables.profiles[1].timezone_set_at == null);
  // A member really on UTC: the zone does not change, and the mark is still set.
  const utc = db(world());
  assertEquals((await save(utc, { action: "timezone", timezone: "UTC" })).body, { ok: true });
  assertEquals(utc.writes, ["update profiles x0", "update profiles x1"]);
});

Deno.test("display name and leaderboard setting", async () => {
  const d = db(world());
  await save(d, { action: "display_name", full_name: "New Name" });
  await save(d, { action: "leaderboard_anonymous", on: true });
  assertEquals([d.tables.profiles[0].full_name, d.tables.profiles[0].leaderboard_anonymous, d.tables.profiles[1].full_name], ["New Name", true, "Them"]);
  assertEquals((await save(d, { action: "display_name", full_name: "x".repeat(121) })).body.error, W.name);
  assertEquals((await save(d, { action: "leaderboard_anonymous", on: "yes" })).status, 400);
});

Deno.test("intro stamps carry the server's clock, whatever the device sends", async () => {
  const d = db(world());
  const r = await save(d, { action: "welcome_seen", at: "1999-01-01T00:00:00Z" });
  assertEquals(r.body, { ok: true, at: "2026-12-18T19:30:00.000Z" });
  assertEquals(d.tables.profiles[0].welcome_seen_at, "2026-12-18T19:30:00.000Z");
  await save(d, { action: "tier3_intro_seen" });
  await save(d, { action: "program_intro_seen" });
  assertEquals(d.tables.athlete_profiles.length, 1);
  assertEquals([d.tables.athlete_profiles[0].user_id, d.tables.athlete_profiles[0].t3_intro_seen_at, d.tables.athlete_profiles[0].program_intro_seen_at], ["u", "2026-12-18T19:30:00.000Z", "2026-12-18T19:30:00.000Z"]);
});

Deno.test("a member bookmarks and rates only their own chat answers", async () => {
  const d = db(world());
  assertEquals((await save(d, { action: "bookmark", message_id: THEIRS, on: true })).status, 404);
  assertEquals((await save(d, { action: "rate_message", message_id: THEIRS, rating: 1 })).status, 404);
  assertEquals(d.writes, []);

  await save(d, { action: "bookmark", message_id: MINE, on: true });
  await save(d, { action: "bookmark", message_id: MINE, on: true });
  assertEquals(d.tables.bookmarks.length, 1);
  await save(d, { action: "bookmark", message_id: MINE, on: false });
  assertEquals(d.tables.bookmarks.length, 0);

  await save(d, { action: "rate_message", message_id: MINE, rating: 1 });
  await save(d, { action: "rate_message", message_id: MINE, rating: -1 });
  assertEquals(d.tables.chat_message_ratings.map((r) => r.rating), [-1]);
  assertEquals((await save(d, { action: "rate_message", message_id: MINE, rating: 5 })).body.error, W.rating);
  await save(d, { action: "rate_message", message_id: MINE, rating: null });
  assertEquals(d.tables.chat_message_ratings.length, 0);
});

Deno.test("a bookmark is removed from the Bookmarks page only by its owner", async () => {
  const d = db({ ...world(), bookmarks: [{ id: MARK, user_id: "u", message_id: MINE }] });
  assertEquals((await save(d, { action: "bookmark_remove", id: MARK }, "them")).status, 404);
  assertEquals((await save(d, { action: "bookmark_remove", id: MARK })).body, { ok: true });
  assertEquals(d.tables.bookmarks.length, 0);
});

Deno.test("a write that fails is told to the member, and an unknown action is refused", async () => {
  const d = db(world(), "update profiles");
  const r = await save(d, { action: "display_name", full_name: "New" });
  assertEquals([r.status, r.body.error], [500, W.unsaved]);
  assertEquals((await save(db(world()), { action: "make_admin" })).status, 400);
});
