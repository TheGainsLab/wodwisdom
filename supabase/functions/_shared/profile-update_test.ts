// deno test supabase/functions/_shared/profile-update_test.ts --no-check --allow-env
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { applyEquipmentChange, applyProposalToProfile, buildProposeProfileUpdateTool, numbersOf, PROFILE_UPDATE_PROMPT, profileCardShown, validateProfileProposal } from "./profile-update.ts";
import { ALL_EQUIPMENT_KEYS } from "./tier-status.ts";
// deno-lint-ignore no-explicit-any
type Any = any;

/** One athlete_profiles row (or none), with the calls recorded. */
function fakeSupa(row: Any | null) {
  const db = { row: row ? { ...row } : null, writes: [] as Any[] };
  const supa = {
    from(_t: string) {
      let op = "select"; let payload: Any = null;
      const run = () => {
        if (op === "select") return { data: db.row ? { goal: db.row.goal, injuries_constraints: db.row.injuries_constraints, equipment: db.row.equipment, lifts: db.row.lifts, skills: db.row.skills, conditioning: db.row.conditioning } : null, error: null };
        if (op === "update") { db.writes.push({ op, payload }); if (!db.row) return { data: [], error: null }; Object.assign(db.row, payload); return { data: [{ user_id: "u" }], error: null }; }
        db.writes.push({ op, payload }); db.row = { ...(db.row ?? {}), ...payload }; return { data: [{ user_id: "u" }], error: null };
      };
      const chain: Any = {
        select() { return chain; }, eq() { return chain; },
        update(p: Any) { op = "update"; payload = p; return chain; },
        upsert(p: Any) { op = "upsert"; payload = p; return chain; },
        maybeSingle() { return Promise.resolve(run()); },
        then(res: Any, rej: Any) { return Promise.resolve(run()).then(res, rej); },
      };
      return chain;
    },
  } as Any;
  return { db, supa };
}
const SNAPSHOT = { days_per_week: 4, goal: "Get strong", injuries_constraints: null };

Deno.test("days per week: only 2 to 6 can be proposed", () => {
  assertEquals(validateProfileProposal({ days_per_week: 4 }), []);
  assert(validateProfileProposal({ days_per_week: 1 }).length === 1);
  assert(validateProfileProposal({ days_per_week: 7 }).length === 1);
  const tool = buildProposeProfileUpdateTool();
  assertEquals([tool.input_schema.properties.days_per_week.minimum, tool.input_schema.properties.days_per_week.maximum], [2, 6]);
});


Deno.test("a card drawn before 2026-12-05 still applies as drawn: its goal line is added to the goal as it is now", async () => {
  // The athlete edited their goal after the card was drawn from SNAPSHOT.
  const { db, supa } = fakeSupa({ goal: "Get strong and fix my snatch", engine_goal: "Get strong" });
  const r = await applyProposalToProfile(supa, "u", SNAPSHOT, { goal_append: "Nov 2026: hold 5 sets of strict HSPU" });
  assertEquals(r.error, null); assertEquals(r.changed, { goal: true });
  assertEquals(db.row.goal, "Get strong and fix my snatch\n\nNov 2026: hold 5 sets of strict HSPU");
  // The Engine's goal is a separate goal (2026-12-17) and is left as it was.
  assertEquals(db.row.engine_goal, "Get strong");
});

Deno.test("a card drawn before 2026-12-05 still applies as drawn: days and its injury text", async () => {
  const { db, supa } = fakeSupa({ goal: null });
  const r = await applyProposalToProfile(supa, "u", SNAPSHOT, { days_per_week: 3, injuries_replace: " Runner's knee, no running " });
  assertEquals(r.changed, { days: true, injuries: true });
  assertEquals([db.row.days_per_week, db.row.injuries_constraints], [3, "Runner's knee, no running"]);
});

Deno.test("no profile row: one is created, so 'Applied' is never shown for nothing", async () => {
  const { db, supa } = fakeSupa(null);
  const r = await applyProposalToProfile(supa, "u", SNAPSHOT, { days_per_week: 5 });
  assertEquals(r.error, null);
  assertEquals(db.writes.map((w: Any) => w.op), ["update", "upsert"]);
  assertEquals([db.row.user_id, db.row.days_per_week], ["u", 5]);
});

Deno.test("nothing to apply is an error, not a silent success", async () => {
  const { supa } = fakeSupa({ goal: "x" });
  assertEquals((await applyProposalToProfile(supa, "u", SNAPSHOT, {})).error, "Nothing to apply.");
});

Deno.test("the coach's instructions no longer say 'next generated month' or send a rebuild to a human", () => {
  assert(!PROFILE_UPDATE_PROMPT.includes("NEXT generated month"));
  assert(!PROFILE_UPDATE_PROMPT.includes("goes through a human"));
  assert(PROFILE_UPDATE_PROMPT.includes("RE-PLANS the weeks of the current month that are not written yet"));
});

// ── Session length on the card (2026-11-23) ────────────────────────────────

Deno.test("session length: only the slider's values (30 to 120 by 15) can be proposed", () => {
  for (const ok of [30, 45, 60, 75, 90, 105, 120]) assertEquals(validateProfileProposal({ session_length_minutes: ok }), []);
  for (const bad of [0, 15, 29, 40, 50, 121, 135, 45.5]) assert(validateProfileProposal({ session_length_minutes: bad }).length === 1, String(bad));
  const tool = buildProposeProfileUpdateTool();
  assertEquals(tool.input_schema.properties.session_length_minutes.enum, [30, 45, 60, 75, 90, 105, 120]);
});

Deno.test("session length is written to the profile and reported as changed", async () => {
  const { db, supa } = fakeSupa({ goal: "Get strong", session_length_minutes: 60 });
  const r = await applyProposalToProfile(supa, "u", SNAPSHOT, { session_length_minutes: 45 });
  assertEquals(r.error, null); assertEquals(r.changed, { session: true });
  assertEquals(db.row.session_length_minutes, 45);
  assertEquals(db.row.goal, "Get strong"); // the goal is not where a session length goes
});

Deno.test("a session length that slipped past validation is refused at apply, nothing written", async () => {
  const { db, supa } = fakeSupa({ goal: "x", session_length_minutes: 60 });
  const r = await applyProposalToProfile(supa, "u", SNAPSHOT, { session_length_minutes: 50 });
  assert(r.error); assertEquals(db.writes, []); assertEquals(db.row.session_length_minutes, 60);
});

Deno.test("the coach is told the session length on file (60 when none is saved) and to propose the field, never goal text", () => {
  assert(PROFILE_UPDATE_PROMPT.includes("propose THIS field: the program's time budget is read from this number, not from the goal text."));
  assert(PROFILE_UPDATE_PROMPT.includes("days per week, goal or session length RE-PLANS"));
});

// ── Equipment on the card (2026-11-23) ─────────────────────────────────────

Deno.test("equipment: only checklist keys, and never the same key in both lists", () => {
  assertEquals(validateProfileProposal({ equipment_dont_have: ["rower"], equipment_have: ["ski_erg"] }), []);
  assert(validateProfileProposal({ equipment_dont_have: ["rowing machine"] })[0].includes("Unknown equipment key"));
  assert(validateProfileProposal({ equipment_have: ["rower"], equipment_dont_have: ["rower"] })[0].includes("cannot be in both"));
  // deno-lint-ignore no-explicit-any
  assert(validateProfileProposal({ equipment_have: "rower" as any }).some((p) => p.includes("must be a list")));
  assert(validateProfileProposal({ equipment_have: [] }).length === 1); // an empty list is no change
  const tool = buildProposeProfileUpdateTool();
  assertEquals(tool.input_schema.properties.equipment_have.items.enum, [...ALL_EQUIPMENT_KEYS]);
  assertEquals(tool.input_schema.properties.equipment_dont_have.items.enum, [...ALL_EQUIPMENT_KEYS]);
  assert(tool.input_schema.properties.equipment_have.description.includes("rope = Climbing Rope"));
});

Deno.test("equipment: only the named keys change, on the FULL record (a key never unticked counts as owned)", () => {
  // A partial stored record: rings unticked, most keys absent.
  const next = applyEquipmentChange({ rings: false, barbell: true }, ["rings"], ["rower", "sled"]);
  assertEquals(Object.keys(next).sort(), [...ALL_EQUIPMENT_KEYS].sort()); // no key left missing
  assertEquals([next.rings, next.rower, next.sled], [true, false, false]);
  const untouched = ALL_EQUIPMENT_KEYS.filter((k) => !["rings", "rower", "sled"].includes(k));
  assert(untouched.every((k) => next[k] === true));
  // A never-reviewed (empty) record: everything owned except what the card names.
  const fromEmpty = applyEquipmentChange({}, [], ["ghd"]);
  assertEquals(ALL_EQUIPMENT_KEYS.filter((k) => fromEmpty[k] === false), ["ghd"]);
  // An explicit false the card did not name stays false.
  assertEquals(applyEquipmentChange({ pegboard: false, rower: true }, [], ["rower"]).pegboard, false);
});

Deno.test("equipment is applied to the record AS IT IS NOW and reported as changed", async () => {
  // The athlete unticked the pegboard on the profile page after the card was drawn.
  const { db, supa } = fakeSupa({ goal: "x", equipment: { pegboard: false, rower: true, ski_erg: false } });
  const r = await applyProposalToProfile(supa, "u", { ...SNAPSHOT, equipment: { rower: true } }, { equipment_dont_have: ["rower"], equipment_have: ["ski_erg"] });
  assertEquals(r.error, null); assertEquals(r.changed, { equipment: true });
  assertEquals([db.row.equipment.rower, db.row.equipment.ski_erg, db.row.equipment.pegboard, db.row.equipment.barbell], [false, true, false, true]);
  assertEquals(Object.keys(db.row.equipment).length, ALL_EQUIPMENT_KEYS.length);
});

Deno.test("the coach sees what is unticked, by the profile's own labels, and is not sent to the profile page for equipment", () => {
  assert(PROFILE_UPDATE_PROMPT.includes("Never send the athlete to the profile page or a human for it"));
});

Deno.test("the coach's own instructions in chat no longer route equipment to the checklist or 'the next generation'", () => {
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  assert(!chat.includes("equipment via the profile's equipment checklist"));
  assert(!chat.includes("until they untick it"));
  assert(!chat.includes("equipment and injury changes apply to the next generation"));
  assert(chat.includes("(days, goal, session length and equipment via propose_profile_update)"));
});

// ── The whole goal (2026-11-23) ────────────────────────────────────────────


// ── The member's numbers (2026-12-01) ──

Deno.test("a number goes in its own field: only fields the profile has, in a form it can hold", () => {
  assertEquals(validateProfileProposal({ lifts: { back_squat: 425 } }), []);
  assertEquals(validateProfileProposal({ skills: { toes_to_bar: "advanced" }, conditioning: { "2k_row": "7:15", "1min_bike_cals": 24 }, bodyweight: 195 }), []);
  assert(validateProfileProposal({ lifts: { zercher_squat: 300 } } as Any).some((p) => p.includes("is not a lift on the profile")));
  assert(validateProfileProposal({ lifts: { back_squat: 0 } }).some((p) => p.includes("must be a weight above 0")));
  assert(validateProfileProposal({ skills: { toes_to_bar: "elite" } }).some((p) => p.includes("must be one of: none, beginner, intermediate, advanced")));
  assert(validateProfileProposal({ conditioning: { marathon: "3:10:00" } } as Any).some((p) => p.includes("is not a benchmark on the profile")));
  assert(validateProfileProposal({ bodyweight: -3 }).some((p) => p.includes("bodyweight must be a weight above 0")));
  // Nothing judges whether a number is a good one.
  assertEquals(numbersOf({ lifts: { deadlift: 900 } }).problems, []);
});

Deno.test("a new max is written to the lift, beside the lifts already there, and never to the goal", async () => {
  const { supa, db } = fakeSupa({ goal: "Get stronger", lifts: { back_squat: 400, deadlift: 500 }, skills: { toes_to_bar: "beginner" }, conditioning: {} });
  const r = await applyProposalToProfile(supa, "u", {} as Any, { lifts: { back_squat: 425 }, skills: { toes_to_bar: "advanced" }, conditioning: { "2k_row": "7:15" }, bodyweight: 195 });
  assertEquals(r.error, null);
  assertEquals(r.changed, { numbers: true });
  assertEquals(db.row.lifts, { back_squat: 425, deadlift: 500 });
  assertEquals(db.row.skills, { toes_to_bar: "advanced" });
  assertEquals(db.row.conditioning, { "2k_row": "7:15" });
  assertEquals(db.row.bodyweight, 195);
  assertEquals(db.row.goal, "Get stronger");
  // A number that slipped past validation is refused at apply, nothing written.
  const bad = fakeSupa({ lifts: { back_squat: 400 } });
  const rb = await applyProposalToProfile(bad.supa, "u", {} as Any, { lifts: { back_squat: -1 } });
  assert(rb.error != null);
  assertEquals(bad.db.writes, []);
});

Deno.test("the coach is offered the profile's own lifts, skills and benchmarks, shown what is stored, and told a number never goes in the goal", () => {
  const tool = buildProposeProfileUpdateTool();
  const props = (tool.input_schema as Any).properties;
  assertEquals(Object.keys(props.lifts.properties).length, 14);
  assertEquals(Object.keys(props.skills.properties).length, 20);
  assertEquals(Object.keys(props.conditioning.properties).length, 7);
  assertEquals(props.skills.properties.hspu.enum, ["none", "beginner", "intermediate", "advanced"]);
  assertEquals(props.lifts.additionalProperties, false);
  assert(PROFILE_UPDATE_PROMPT.includes("A number or a rating never belongs in the goal; never send the athlete to the profile page for it."));
  assert(PROFILE_UPDATE_PROMPT.includes("weeks already written keep their loads"));
  // What they say against what is on file (founder, 2026-12-01).
  assert(PROFILE_UPDATE_PROMPT.includes("say what is on file and ask which is right before you propose anything"));
  // The chat hands the card the stored numbers, so it can show old → new.
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  for (const f of ["lifts: (athleteProfile?.lifts", "skills: (athleteProfile?.skills", "conditioning: (athleteProfile?.conditioning", "bodyweight: (athleteProfile?.bodyweight", "units: (athleteProfile?.units"]) assert(chat.includes(f), f);
});

Deno.test("every field the card can carry is copied from the coach's proposal onto the card", () => {
  // 2026-12-01: the four number fields were added to the tool and to the apply
  // step but not to the one place the chat builds the card from. The member
  // got an empty card. Each field of ProfileProposal has to appear there.
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  const built = chat.slice(chat.indexOf("const pProposal: ProfileProposal = {"), chat.indexOf("// A dry run records no proposal"));
  const src = Deno.readTextFileSync(new URL("./profile-update.ts", import.meta.url));
  const iface = src.slice(src.indexOf("export interface ProfileProposal {"), src.indexOf("/** A proposal's equipment list, cleaned"));
  const fields = [...iface.matchAll(/^  ([a-z_]+)\?:/gm)].map((m) => m[1]);
  assertEquals(fields.length, 12);
  // The two the coach no longer sends (2026-12-05) are on old cards only.
  for (const f of fields.filter((x) => x !== "goal_append" && x !== "injuries_replace")) assert(built.includes(`${f}:`), `the card is not given ${f}`);
});

// ── The card no longer carries its own copy of the profile (2026-12-04) ────

Deno.test("the card's tool points at THEIR PROFILE and repeats none of the member's values", () => {
  const d = buildProposeProfileUpdateTool().description;
  assert(d.includes("What their profile holds now is in THEIR PROFILE, whole"));
  for (const gone of ["Their profile now", "UNTICKED", "days_per_week=", "lifts=", "skills="]) assert(!d.includes(gone), gone);
});

// ── The goal and the injury note are the member's own boxes (2026-12-05) ───

Deno.test("the coach writes no goal or injury text: it can only ask for the box to be shown", () => {
  const props = buildProposeProfileUpdateTool().input_schema.properties as Any;
  assert(!("goal_append" in props) && !("injuries_replace" in props));
  assertEquals([props.edit_goal.type, props.edit_injuries.type], ["boolean", "boolean"]);
  assertEquals(validateProfileProposal({ edit_goal: true }), []);
  assertEquals(validateProfileProposal({ edit_injuries: true }), []);
  assert(validateProfileProposal({ goal_append: "Dec 2026 update: Hyrox" } as Any).some((x) => x.includes("You do not write the goal")));
  assert(validateProfileProposal({ injuries_replace: "Sore shoulder" } as Any).some((x) => x.includes("You do not write the injury note")));
  assert(PROFILE_UPDATE_PROMPT.includes("THEIR GOAL AND THEIR INJURY NOTE ARE THEIR OWN WORDS, and you never write either."));
  for (const gone of ["goal_append", "injuries_replace", "carry over"]) assert(!PROFILE_UPDATE_PROMPT.includes(gone), gone);
  // The coach offers no wording for the box at all (founder, 2026-12-05).
  assert(PROFILE_UPDATE_PROMPT.includes("Do NOT suggest, draft or quote wording for it: what goes in the box is theirs to write."));
});

Deno.test("what the member typed in the box is what is saved, for the goal and the injury note alike", async () => {
  const snap = { days_per_week: 4, goal: "Get strong", injuries_constraints: "Achilles tendinitis" };
  const { db, supa } = fakeSupa({ goal: "Get strong", engine_goal: "Get strong", injuries_constraints: "Achilles tendinitis" });
  const r = await applyProposalToProfile(supa, "u", snap, { edit_goal: true, edit_injuries: true }, { goal: " Hyrox in March ", injuries: "Achilles tendinitis. Sore right shoulder." });
  assertEquals(r.error, null); assertEquals(r.changed, { goal: true, injuries: true });
  // The Engine's goal is a separate goal (2026-12-17): the card does not copy the profile's goal into it.
  assertEquals([db.row.goal, db.row.engine_goal, db.row.injuries_constraints], ["Hyrox in March", "Get strong", "Achilles tendinitis. Sore right shoulder."]);
});

Deno.test("an emptied box is saved the way the profile page saves it; a box left as shown saves nothing", async () => {
  const snap = { days_per_week: 4, goal: "Get strong", injuries_constraints: "Achilles tendinitis" };
  const a = fakeSupa({ goal: "Get strong", injuries_constraints: "Achilles tendinitis" });
  const cleared = await applyProposalToProfile(a.supa, "u", snap, { edit_goal: true, edit_injuries: true }, { goal: "", injuries: "  " });
  assertEquals(cleared.error, null);
  // An emptied injury note is stored empty (2026-12-17), not as the word "None".
  assertEquals([a.db.row.goal, a.db.row.engine_goal, a.db.row.injuries_constraints], [null, undefined, null]);
  const b = fakeSupa({ goal: "Get strong", injuries_constraints: "Achilles tendinitis" });
  const untouched = await applyProposalToProfile(b.supa, "u", snap, { edit_goal: true, edit_injuries: true }, { goal: "Get strong ", injuries: "Achilles tendinitis" });
  assertEquals(untouched.error, "Nothing to apply."); assertEquals(b.db.writes.length, 0);
  // A saved "None" is an empty box: leaving it empty is no change.
  const c = fakeSupa({ goal: null, injuries_constraints: "None" });
  const none = await applyProposalToProfile(c.supa, "u", { days_per_week: 4, goal: null, injuries_constraints: "None" }, { edit_injuries: true }, { injuries: "" });
  assertEquals(none.error, "Nothing to apply."); assertEquals(c.db.writes.length, 0);
});

Deno.test("an edit made on the profile page after the card was shown is never overwritten", async () => {
  const snap = { days_per_week: 4, goal: "Get strong", injuries_constraints: "Achilles tendinitis" };
  const g = fakeSupa({ goal: "Get strong and fix my snatch", injuries_constraints: "Achilles tendinitis" });
  const goal = await applyProposalToProfile(g.supa, "u", snap, { edit_goal: true }, { goal: "Hyrox in March" });
  assert((goal.error ?? "").includes("Your goal was changed after this card was shown")); assertEquals(g.db.writes.length, 0);
  const i = fakeSupa({ goal: "Get strong", injuries_constraints: "Achilles tendinitis, torn calf" });
  const inj = await applyProposalToProfile(i.supa, "u", snap, { edit_injuries: true }, { injuries: "Sore shoulder" });
  assert((inj.error ?? "").includes("Your injury note was changed after this card was shown")); assertEquals(i.db.writes.length, 0);
});

Deno.test("text sent for a box the card did not show is ignored", async () => {
  const snap = { days_per_week: 4, goal: "Get strong", injuries_constraints: null };
  const { db, supa } = fakeSupa({ goal: "Get strong" });
  const r = await applyProposalToProfile(supa, "u", snap, { days_per_week: 3 }, { goal: "Something else", injuries: "Made up" });
  assertEquals(r.changed, { days: true });
  assertEquals([db.row.goal, db.row.injuries_constraints], ["Get strong", undefined]);
});

Deno.test("card: the injury box opens empty for a saved None; each named item shows what it was and becomes", () => {
  const current = { days_per_week: null, goal: null, injuries_constraints: "None", equipment: { rower: true, ski_erg: false } };
  const shown = profileCardShown(current, { equipment_have: ["ski_erg"], equipment_dont_have: ["rower", "ghd"] });
  assertEquals(shown.injuries_box, "");
  assertEquals(shown.equipment_lines.map((l) => [l.key, l.was, l.now]), [
    ["ski_erg", "Don't have", "Have"],
    ["rower", "Have", "Don't have"],
    // Never unticked (absent from the record) reads as owned, as the profile shows it.
    ["ghd", "Have", "Don't have"],
  ]);
  assertEquals(shown.equipment_lines[2].label, "GHD");
  assertEquals(profileCardShown({ ...current, injuries_constraints: "Left knee", equipment: null }, {}), { injuries_box: "Left knee", equipment_lines: [] });
});
