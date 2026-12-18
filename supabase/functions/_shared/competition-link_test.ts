/**
 * Stage 6a: the server saves the competition link.
 * Run: deno test --no-check --allow-read --allow-env
 */
import { assert, assertEquals } from "jsr:@std/assert";
import { clearCompetitionLink, LINK_REFUSALS, linkRefusal, saveCompetitionLink } from "./competition-link.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));
const ME = "me", OTHER = "other";

Deno.test("an athlete another member holds is refused; a free one, or one only this member holds, is not", () => {
  assertEquals(linkRefusal(ME, "777", null, []), null);
  assertEquals(linkRefusal(ME, "777", null, [ME]), null);
  assertEquals(linkRefusal(ME, "777", null, [OTHER]), "HELD_BY_ANOTHER");
  assertEquals(linkRefusal(ME, "777", null, [ME, OTHER]), "HELD_BY_ANOTHER");
});

Deno.test("a member with a link cannot swap it; the link they already have stays, shared or not", () => {
  assertEquals(linkRefusal(ME, "888", "777", []), "ALREADY_LINKED");
  // The four links shared before the rule are left until the owner decides them.
  assertEquals(linkRefusal(ME, "777", "777", [ME, OTHER]), null);
  assertEquals(linkRefusal(ME, "", null, []), "MISSING_ID");
});

// A stand-in database: one profile table, and a record of what was written.
function db(rows: Array<Record<string, unknown>>) {
  const writes: Array<Record<string, unknown>> = [];
  const supa = {
    from: (_t: string) => ({
      select: (_c: string) => ({
        eq: (col: string, val: unknown) => {
          const hit = rows.filter((r) => r[col] === val);
          return Object.assign(Promise.resolve({ data: hit, error: null }), { maybeSingle: () => Promise.resolve({ data: hit[0] ?? null, error: null }) });
        },
      }),
      upsert: (row: Record<string, unknown>) => { writes.push(row); return Promise.resolve({ error: null }); },
    }),
  };
  // deno-lint-ignore no-explicit-any
  return { supa: supa as any, writes };
}

Deno.test("a refused link writes nothing, and says why in words a member can read", async () => {
  const held = db([{ user_id: OTHER, competition_athlete_id: "777" }]);
  const a = await saveCompetitionLink(held.supa, ME, "777");
  assertEquals([a.status, a.body.ok, held.writes.length], [409, false, 0]);
  assert(!a.body.ok && a.body.code === "HELD_BY_ANOTHER" && a.body.error === LINK_REFUSALS.HELD_BY_ANOTHER);

  const mine = db([{ user_id: ME, competition_athlete_id: "111" }]);
  const b = await saveCompetitionLink(mine.supa, ME, "777");
  assertEquals([b.status, mine.writes.length], [409, 0]);

  const blank = db([]);
  assertEquals((await saveCompetitionLink(blank.supa, ME, "  ")).status, 400);
});

Deno.test("an athlete the competition service cannot show is not linked", async () => {
  // No service configured here: the read comes back empty, as it does on an outage.
  const free = db([]);
  const a = await saveCompetitionLink(free.supa, ME, "777");
  assertEquals([a.status, free.writes.length], [404, 0]);
  assert(!a.body.ok && a.body.code === "NOT_FOUND");
});

Deno.test("only an admin removes a link", async () => {
  const d = db([{ user_id: ME, competition_athlete_id: "777" }]);
  assertEquals([(await clearCompetitionLink(d.supa, ME, false)).status, d.writes.length], [403, 0]);
  const ok = await clearCompetitionLink(d.supa, ME, true);
  assertEquals([ok.status, d.writes.length, d.writes[0].competition_athlete_id, d.writes[0].competition_athlete_label], [200, 1, null, null]);
});

Deno.test("the name stored with a link is the service's, and the page writes no part of the link", () => {
  const rules = read("./competition-link.ts");
  assert(rules.includes("competition_athlete_label: name.trim()") && rules.includes("const name = bundle?.identity?.name;"));
  const page = read("../../../src/components/competitionHistory/CompetitionHistoryExperience.tsx");
  assert(!page.includes(".from('athlete_profiles')"));
  assert(page.includes("callCompetitionLink({ action: 'link', competition_athlete_id: pendingBundle.identity.competitor_id })"));
});
