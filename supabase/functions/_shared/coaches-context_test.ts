/**
 * coaches-context_test.ts — step 1 of aligning the coaches (founder,
 * 2026-11-28): every coach sees the same information.
 *
 *   - the written program in full, with what the plan said each block is for,
 *     the purpose line the athlete sees and the percentage of max;
 *   - the plan for weeks not yet written;
 *   - the same library sections in every chat;
 *   - the block briefing reads goal, injuries, equipment and notes, and no
 *     longer uses an archived program's sessions or evaluation.
 *
 * Nothing here gives a coach a new ability to change anything.
 */
import { assert, assertEquals } from "jsr:@std/assert";
import { formatBlock, MOVEMENT_COLUMNS, BLOCK_COLUMNS, planLine, v3DaysFromRows } from "./v3-workout-prose.ts";
import { pullDayBlocks } from "./member-record.ts";
import { formatV3ProgramMonth, monthPlanText } from "./training-program.ts";
import { PROFILE_ON_FILE_COLUMNS } from "./profile-on-file.ts";
import { MEMBER_PROFILE_COLUMNS } from "./member-record.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));

const mv = (movement: string, extra: Any = {}): Any => ({
  block_id: "b", movement, sets: null, reps: null, rep_scheme: null, calories: null, weight: null, weight_unit: null,
  rpe: null, time_seconds: null, distance: null, distance_unit: null, scaling_note: null, sort_order: 0, ...extra,
});

Deno.test("a block is shown with what the plan said it is for, the purpose line the athlete sees, and the percentage of max", () => {
  const strength = formatBlock(
    { id: "s", block_type: "strength", block_label: null, block_scheme: "Same weight across all sets.", time_cap_seconds: null, block_intent: { focus: "Bench Press", scheme: "5x5 @75%", coaching_focus: "upper_body_pressing", purpose: "develop", source_priority_rank: 1 } },
    [mv("Bench Press", { sets: 5, rep_scheme: [5, 5, 5, 5, 5], weight: 185, weight_unit: "lbs", target_pct_1rm: 75 })],
  );
  assertEquals(strength, ["Strength", "Same weight across all sets.", "Plan: Bench Press · 5x5 @75%", "Bench Press — 5×5 · 185lbs · 75% of max"].join("\n"));
  // The old ranking tags on a stored block are not passed on.
  for (const gone of ["upper_body_pressing", "develop", "priority"]) assert(!strength.includes(gone), gone);

  const skills = { id: "k", block_type: "skills", block_label: null, block_scheme: null, time_cap_seconds: null, block_intent: { skills: ["Muscle-Ups"], focus: "Ring muscle-up transition drills" } };
  assertEquals(planLine(skills), "skills: Muscle-Ups · Ring muscle-up transition drills");
  assertEquals(planLine({ id: "a", block_type: "accessory", block_label: null, block_scheme: null, time_cap_seconds: null, block_intent: { focus: "Bench Press — triceps and pressing volume" } }), "Bench Press — triceps and pressing volume");

  const metcon = formatBlock(
    { id: "m", block_type: "metcon", block_label: null, block_scheme: "AMRAP 18", time_cap_seconds: 1080, stimulus_note: "Steady aerobic grind — hold a pace you could keep for 25 minutes.", block_intent: { focus: "long" } },
    [mv("Rowing", { distance: 500, distance_unit: "m" }), mv("Air Squat", { max_effort: true }), mv("Air Bike", { cal_scheme: [21, 15, 9] })],
  );
  assert(metcon.includes("Plan: time domain: long"));
  // The plan's minutes for a block reach the coach; a block without any says nothing about time.
  assertEquals(planLine({ id: "t", block_type: "strength", block_label: null, block_scheme: null, time_cap_seconds: null, block_intent: { focus: "Back Squat", scheme: "5x5 @75%", target_minutes: 18 } }), "Back Squat · 5x5 @75% · planned 18 min");
  assertEquals(planLine({ id: "u", block_type: "strength", block_label: null, block_scheme: null, time_cap_seconds: null, block_intent: { focus: "Back Squat" } }), "Back Squat");
  assert(metcon.includes("Purpose (shown to the athlete): Steady aerobic grind — hold a pace you could keep for 25 minutes."));
  assert(metcon.includes("Air Squat — max effort in remaining time"));
  assert(metcon.includes("Air Bike — 21-15-9 cal"));
  // A month planned before the typed field: only the time domain is passed on.
  assertEquals(planLine({ id: "o", block_type: "metcon", block_label: null, block_scheme: null, time_cap_seconds: null, block_intent: { focus: "long · build, sustained even-split aerobic · aerobic_capacity" } }), "time domain: long");
  // A block with no plan and no purpose reads as before.
  assertEquals(formatBlock({ id: "w", block_type: "warm-up", block_label: "Prep", block_scheme: null, time_cap_seconds: null }, [mv("Air Squat", { reps: 10 })]), "Warm-up\nPrep\nAir Squat — 10 reps");
});

Deno.test("every query that builds workout text loads every column the text is built from", () => {
  for (const col of ["cal_scheme", "max_effort", "distance_scheme", "target_pct_1rm", "rep_scheme", "scaling_note"]) assert(MOVEMENT_COLUMNS.includes(col), col);
  for (const col of ["stimulus_note", "block_intent", "block_scheme", "time_cap_seconds"]) assert(BLOCK_COLUMNS.includes(col), col);
  // The rows are read in ONE place (member-record.ts pullDayBlocks), with the
  // column lists passed to it: this file reads nothing itself.
  const src = read("./v3-workout-prose.ts");
  assertEquals((src.match(/\.select\(/g) ?? []).length, 0);
  assert(!src.includes("member-record.ts\""), "the day text reads the member for itself");
  const record = read("./member-record.ts");
  assert(record.includes(".select(blockColumns)") && record.includes(".select(movementColumns)"));
});

Deno.test("many days are read in two queries and returned by day", async () => {
  const calls: string[] = [];
  const supa: Any = { from: (t: string) => ({ select: () => ({ in: () => ({ order: () => {
    calls.push(t);
    return Promise.resolve({ data: t === "program_blocks_v2"
      ? [{ id: "b1", program_workout_id: "d1", block_type: "strength", block_scheme: "5 x 5", sort_order: 1 }, { id: "b2", program_workout_id: "d2", block_type: "metcon", block_scheme: "AMRAP 10", sort_order: 1 }]
      : [mv("Back Squat", { block_id: "b1", sets: 5, reps: 5 }), mv("Burpee", { block_id: "b2", reps: 10 })] });
  } }) }) }) };
  const text = async (ids: string[]) => {
    const rows = await pullDayBlocks(supa, ids, BLOCK_COLUMNS, MOVEMENT_COLUMNS);
    return v3DaysFromRows(rows.blocks as Any, rows.movements as Any);
  };
  const days = await text(["d1", "d2", "d3"]);
  assertEquals(calls, ["program_blocks_v2", "program_movements_v2"]);
  assertEquals(days.get("d1"), "Strength\n5 x 5\nBack Squat — 5×5");
  assertEquals(days.get("d2"), "Metcon\nAMRAP 10\nBurpee — 10 reps");
  assertEquals(days.has("d3"), false);
  assertEquals((await text([])).size, 0);
});

Deno.test("the coach reads every written day of the month in full, then the plan for the weeks not yet written", () => {
  const skeleton = { weeks: [
    { week_num: 1, weekly_intent: "build", days: [] },
    { week_num: 2, weekly_intent: "build", days: [
      { day_num: 1, primary_lift: "Bench Press", strength_scheme: "4x4 @80%", skill_names: ["Muscle-Ups"], skill_focus: "linked sets", accessory_focus: "Bench Press — triceps", metcon_time_domain: "medium" },
      { day_num: 2, primary_lift: "Snatch", strength_scheme: "6x2 @75%", skill_focus: "L-sit holds", metcon_time_domain: "long" },
    ] },
  ] };
  // The plan is written in full, every week (2026-12-09): the week writer
  // reads it here and is sent no other copy.
  const outline = monthPlanText(3, skeleton);
  assert(outline.startsWith("THE MONTH'S PLAN — month 3"));
  // A week is named as the member's pages number it, with its place in the month.
  assert(outline.includes("Week 9 (Month 3, Week 1) (build):") && outline.includes("Week 10 (Month 3, Week 2) (build):"));
  assert(monthPlanText(1, skeleton).includes("Week 1 (build):") && monthPlanText(1, skeleton).includes("Week 2 (build):"));
  for (const line of ["  Day 1", "    Strength: Bench Press, 4x4 @80%", "    Skills: Muscle-Ups", "    Skill focus: linked sets", "    Accessory: Bench Press — triceps", "    Metcon time domain: medium", "    Strength: Snatch, 6x2 @75%", "    Skill focus: L-sit holds", "    Metcon time domain: long"]) assert(outline.split("\n").includes(line), line);
  // An older plan's metcon line is written as it stands.
  const older = monthPlanText(1, { weeks: [{ week_num: 2, days: [{ day_num: 1, primary_lift: "Deadlift", metcon_focus: "short · build, high-output · anaerobic_capacity" }] }] });
  assert(older.includes("    Metcon line: short · build, high-output · anaerobic_capacity"));
  assertEquals(monthPlanText(1, null), "");
  const long = "Strength\n5 x 5\nBack Squat — 5×5 · 300lbs · 75% of max\n\nMetcon\nAMRAP 18\n" + "Movement line that is longer than one hundred and twenty characters when everything on the day is written out in full for the coach";
  const text = formatV3ProgramMonth({ id: "p", name: "My Program" } as Any, 3, [
    { id: "d2", week_num: 1, day_num: 2, sort_order: 2 }, { id: "d1", week_num: 1, day_num: 1, sort_order: 1 },
  ], new Map([["d1", long], ["d2", "Strength\nDeadlift — 4×4"]]), outline);
  assert(text.startsWith('TRAINING PROGRAM: "My Program" — month 3. Every written day in full:'));
  // A week is named as the pages number it, with its place in the month.
  assert(text.indexOf("=== Week 9 (Month 3, Week 1), Day 1 ===") > 0 && text.indexOf("=== Week 9 (Month 3, Week 1), Day 1 ===") < text.indexOf("=== Week 9 (Month 3, Week 1), Day 2 ==="));
  assert(text.includes(long)); // not cut to one short line
  assert(text.endsWith(outline));
  const src = read("./training-program.ts");
  assert(!src.includes("summary.length > 120"));
});

Deno.test("every chat searches the same library sections and reads the evaluation, not a ranked plan", () => {
  const chat = read("../chat/index.ts");
  assert(chat.includes("const scopedChat = !!workout_id || engineCoachingMode;"));
  assert(!chat.includes("if (!workout_id && !engineCoachingMode) {\n      try {\n        const userBlock = recentTurnsForRewrite"));
  assert(!chat.includes('engineCoachingMode\n        ? ["engine", "journal"]'));
  assert(chat.includes('const filterCategories = questionType === "methodology"'));
  assert(chat.includes('if (scopedChat && questionType === "meta") questionType = "personal_programming";'));
  assert(read("./member-record-text.ts").includes("renderSavedEvaluationForCoach(r.evaluations.data.shown)"));
  assert(chat.includes(': k === "evaluation" ? userTier !== "free_trial"'));
  assert(!chat.includes("coach_states"), "chat still reads the stored coach state");
  for (const gone of ["renderCoachStateForChat", '"adjustment-rules"', '"no-program"', "No profile on file.", "Honor the coaching plan"]) {
    assert(!chat.includes(gone), `chat still has ${gone}`);
  }
  // The question is no longer sent twice.
  assert(chat.includes("if (last && last.role === \"user\" && typeof last.content === \"string\" && last.content.trim() === String(question).trim()) prior.pop();"));
});

Deno.test("the block briefing reads what the chats read, and nothing from an archived program", () => {
  const wr = read("../workout-review/index.ts");
  // The profile comes from the member record, read once (2026-12-04), not
  // from a read of its own; the archive date comes off that same row.
  assert(wr.includes('await loadMemberRecord(supa, user.id, { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS, month: "member" }, ["account", "engine_detail", "coach_changes"])'));
  assert(!wr.includes('from("athlete_profiles")'), "the briefing reads the profile table for itself");
  assert(!wr.includes("loadArchiveCutoff"), "the briefing reads the archive date a second time");
  // One profile block, the chat's (2026-12-04): the briefing no longer builds its own.
  assert(wr.includes('const file = memberTextFromRecord(record, { reader: "coach" });'));
  assert(wr.includes("sectionsText(file, COACH_SECTIONS)"));
  for (const gone of ["formatAthleteProfile", "buildProfileOnFileBlock"]) assert(!wr.includes(gone), `the briefing still has ${gone}`);
  for (const own of ["savedRequestsBlock(", "recentHistoryFromRows(", "renderSavedEvaluationForCoach(", "buildMemberProfileBlock("]) assert(!wr.includes(own), `the briefing still writes a section itself: ${own}`);
  assert(read("./member-record-text.ts").includes("hideArchivedPrograms: true"));
  assert(!wr.includes("coach_states"), "the briefing still reads the stored coach state");
  for (const gone of ["renderCoachStateForChat", "plan-grounding", "THE ATHLETE'S CURRENT COACHING PLAN", "serves a ranked priority, say so"]) {
    assert(!wr.includes(gone), `the briefing still has ${gone}`);
  }
  assert(wr.includes("never cue around equipment they do not have, and respect what they said about an injury"));
  for (const col of ["goal", "injuries_constraints", "equipment"]) assert((PROFILE_ON_FILE_COLUMNS as readonly string[]).includes(col), col);
  for (const col of PROFILE_ON_FILE_COLUMNS) assert((MEMBER_PROFILE_COLUMNS as readonly string[]).includes(col), `the member record does not read ${col}`);
});

// ── Step 2: one set of rules (founder, 2026-11-28) ──

Deno.test("the avoid list: the coach warns once and makes the change the athlete asks for; it is no longer told to refuse", () => {
  const chat = read("../chat/index.ts");
  // One rule (2026-12-01) for the profile, the member's own saved requests and their equipment.
  // Two separate checks since 2026-12-04, each tied to its own source.
  assert(chat.includes("There are two separate checks. Make each on its own, and never give one as the reason for the other."));
  assert(chat.includes("EQUIPMENT: find what the request needs in the Equipment checklist in THEIR PROFILE. Only an item marked NO is missing."));
  assert(chat.includes("THINGS TO AVOID: their injury note, or one of their own saved requests, speaks against it."));
  assert(chat.includes("If either check finds something, make the change they asked for, and when you tell them what changed, say once, in one sentence, what is on file."));
  assert(chat.includes("Do not refuse, do not ask them to justify it, and do not repeat it."));
  assert(chat.includes("Never put such a thing into a block on your own."));
  // The two rules it replaced are gone, not left beside it.
  for (const gone of ["do_not_program is what their profile says to avoid", "equipment_not_available comes from the profile's checklist"]) {
    assert(!chat.includes(gone), `chat still says "${gone}"`);
  }
  for (const gone of ["do_not_program list is ABSOLUTE", "even when asked by name", "offer the closest safe alternative"]) {
    assert(!chat.includes(gone), `chat still says "${gone}"`);
  }
  // The rule it used to contradict is still there.
  assert(chat.includes("IF THEY SAY THEY WANT THE CHANGE, MAKE IT"));
  assert(!read("./block-edit.ts").includes("do_not_program list is absolute"));
});

Deno.test("stale lines are gone: a coaching plan's lift priorities, rearranging a week, and who reads a note", () => {
  const chat = read("../chat/index.ts");
  for (const gone of ["lift priorities from a coaching plan", "rearranging a week around travel or soreness", "more current than their profile or coaching plan", "coach-proposed block edits avoid those movements"]) {
    assert(!chat.includes(gone), `chat still says "${gone}"`);
  }
  assert(chat.includes("never speak of a 'next generated month' or a program rebuild as if they applied."));
  assert(chat.includes("Day-to-day questions are YOURS to answer right here: how to scale, a movement swap, how to pace, each within NUMBERS ABOUT THE ATHLETE."));
  const notes = read("./coach-notes.ts");
  assert(!notes.includes("Read before every Engine block"));
  assert(notes.includes("the Engine reads it only when this athlete's AI Sequencing is on"));
});

// ── Step 3: the coach works out what an issue touches, and resolves it out of sight ──
// Founder, 2026-11-28: the athlete says what is wrong and the coach works out
// which blocks it touches. 2026-11-29: "the resolution should happen out of
// sight" — the coach makes the change; the athlete approves nothing.

Deno.test("the coach can change blocks in the Chat tab and the day chat, never the Engine day chat", () => {
  const chat = read("../chat/index.ts");
  // Every chat of a Programming member is given the facts about their days; the tool is not mounted in the Engine day chat.
  assert(chat.includes('if (userTier === "ai_programming" || userTier === "all_access") {'));
  assert(chat.includes("const ctx = engineCoachingMode ? null : blockEditContextOf(profileSection.data);"));
  assert(chat.includes("if (view.position && ctx) {"));
  assert(chat.includes("const view = editViewFromRecord(record, openWorkoutId);"));
  assert(chat.includes("WHAT A CHANGE CAN REACH"));
  // The open day is a section of the member's text (2026-12-09); what a
  // change can reach rides after the member's text, in every chat.
  const shared = chat.slice(chat.indexOf("const systemShared ="), chat.indexOf("COACH_SCOPE;"));
  assert(shared.indexOf("sectionsText(file, read) +") > 0 && shared.indexOf("editBlocksContext +") > shared.indexOf("sectionsText(file, read) +"));
  assert(!chat.includes("workoutContext"));
});

Deno.test("the coach passes the request to the writer and reports what the writer did: no approval, no asking the athlete to pick a replacement", () => {
  const chat = read("../chat/index.ts");
  for (const must of [
    "YOU work out which days it is for and for how long, and send what they asked for to the program's writer with change_blocks. The writer decides what goes in and makes the change. It is saved at once.",
    "They do not approve it, pick the replacement, name a block, or tap anything",
    // The coach is the go-between and speaks after the writer (founder, 2026-12-12).
    "You are the go-between: the athlete tells you, you tell the writer, the writer changes the program, and you tell the athlete what the writer did.",
    "SAY NOTHING TO THE ATHLETE ABOUT THE CHANGE UNTIL THE WRITER HAS REPORTED BACK. Call change_blocks first, with no text before it.",
    "in request, give what the athlete asked for in their own words and add nothing: no replacement, no suggestion, no reason of your own.",
    // The coach names the days (founder, 2026-12-03); the server turns no period word into days.
    "WHICH DAYS: you name the exact written days the change is for, in days, from THEIR PROGRAM DAYS",
    "In a day chat the day open on their screen settles it: 'today' is that day and 'this week' is the untrained days of that day's week, and nothing else.",
    "ask ONCE, offering the real choices by name",
    "A date they give ('until Sunday', 'tomorrow') names a program day only when their file shows that day scheduled on that date; never work days out from dates yourself.",
    "Name the days ('Week 2 Days 2 to 5') so they can see which days you took them to mean.",
    "Do not ask them to choose or approve what replaces something: the writer decides.",
    "You do NOT pick blocks and you do NOT write sets, reps or loads.",
    "warm-up, skills, strength, accessory, metcon, cardio and cool-down alike",
    // Adding work inside a block is a change it can make; only a new block or day, or deleting one, is not.
    "A change can alter anything inside a block that exists, including adding work to it. The one thing it cannot do is create a new block or a new day, or delete one.",
    // No cardio block is added for anyone (founder, 2026-12-01): the coach points to Engine.
    "The program does not add cardio sessions or cardio blocks: when the athlete asks for one to be added, tell them Year of the Engine is the program for that.",
    "do not defend what you did",
    // The record of each change is in their text (founder, 2026-12-10).
    "NEVER say a change is made unless change_blocks answered in this message that it was saved, or it is listed in CHANGES THE COACH MADE TO THEIR PROGRAM.",
    "A change listed there as in force is made: do not make it again.",
  ]) assert(chat.includes(must), `chat is missing: ${must}`);
  for (const gone of [
    "tell the athlete to open that day and ask you there",
    "tell the athlete to open the day and ask there",
    "TODAY'S BLOCKS",
    "members think of a change as TODAY, THIS WEEK, THIS MONTH or FOREVER",
    "this week is their training week",
    "You do NOT pick days or blocks",
    "propose_block_edit",
    "judge INCLUSIVELY",
    "the athlete unticks what they do not want",
    "Apply / Keep buttons",
    "Nothing changes unless they tap Apply.\\n\" +\n        \"- Questions",
  ]) assert(!chat.includes(gone), `chat still says "${gone}"`);
});

Deno.test("weeks not written yet: the athlete's own request is kept for as long as they meant, with nothing the coach adds", () => {
  const chat = read("../chat/index.ts");
  assert(chat.includes("With any of the three, also give request_to_keep"));
  assert(chat.includes("'next_week' when they mean the week after and it is NOT written yet (if it is written, name its days and keep 'none')."));
  assert(chat.includes("Write what THEY asked, in one short sentence, and nothing else: no replacements, no suggestions, no reasons of your own."));
  assert(chat.includes("call change_blocks with keep and request_to_keep and no days"));
  assert(chat.includes("Do not use propose_coach_note for a change to their training."));
  // Saved by the server in the same step, for exactly that long.
  assert(chat.includes("const horizon = keptAs(keepOf(input.keep));"));
  assert(chat.includes('program_id: horizon === "this_month" ? (editPosition?.programId ?? null) : null,'));
  assert(chat.includes('...(horizon === "this_month" ? { month_number: editPosition?.month ?? null } : {}),'));
  // How long each lasts is one rule on the server (coach-notes.ts noteExpiry).
  assert(chat.includes("expires_at: noteExpiry(horizon),"));
  // What is kept does not depend on a guess at their week: the coach names a written week's days itself.
  assert(chat.includes("const keepIt = !!request;"));
  assert(!chat.includes("nextWeekIsWritten"));
  // The coach reads this-month notes for the month the athlete is in.
  assert(read("./member-record-text.ts").includes('input.reader === "coach" ? savedRequestsForCoach(r.saved_requests.data, at, now, zone)'));
});

Deno.test("the coach always knows today's date and which days are trained; it is never told which day they are 'on'", () => {
  const chat = read("../chat/index.ts");
  const text = read("./member-record-text.ts");
  assert(text.includes(`{ key: "today", title: "TODAY'S DATE (the athlete's local date)", text: today }`));
  // The facts (block-edit.ts programDaysFacts), and the rule that goes with them.
  assert(text.includes('{ key: "position", title: "WHICH DAYS THEY HAVE TRAINED", text: trained, read: true }'));
  // What is next is answered from counted facts (what-is-next_test.ts); the 2026-12-03 "never name a next session" is gone.
  assert(chat.includes("They may train any written day, in any order, and skip days.") && !chat.includes("NEVER state a 'current day' or 'next session' as a fact."));
  const athlete = chat.slice(chat.indexOf("const systemAthlete ="), chat.indexOf("COACH_SCOPE;"));
  assert(athlete.includes("sectionsText(file, read)") && athlete.includes('(has("position") ? PROGRAM_DAYS_RULES : "")'));
  // Both guesses are gone: the "AI PROGRAM ... Current" block and the training-week line.
  for (const gone of ["AI PROGRAM:", "aiProgramContext", "Progress: ${completedDays}", "Current: Week", "positionLine", "WHERE THEY ARE IN THE PROGRAM", "trainingWeek", "DAYS A CHANGE CAN REACH"]) {
    assert(!chat.includes(gone), `chat still has "${gone}"`);
  }
  // With every written day trained there is still a tool: a request can be kept for the weeks to come.
  assert(chat.includes("a week not written yet has nothing to change (a request can be kept for it: change_blocks with keep and request_to_keep)"));
  assert(!chat.includes("BLOCKS YOU CAN CHANGE"));
  // The member's file carries the same facts, from the same writer.
  const file = read("./member-record-text.ts");
  // Since 2026-12-18 the program page's next-week sentence follows them.
  assert(file.includes('const trained = from("which days are trained", [r.program, r.trained], () =>') && file.includes('[view?.facts ?? "", view?.facts ? nextWeek : ""].filter(Boolean).join("\\n")));'));
  assert(!file.includes("positionLine"));
});

Deno.test("a change is saved at once, the answer to the coach says exactly what was saved, and the screen gets a receipt", () => {
  const chat = read("../chat/index.ts");
  const from = chat.indexOf("if (tu.name !== CHANGE_BLOCKS_TOOL || tu.parse_failed) {");
  const to = chat.indexOf("// Continue the turn: assistant leg", from);
  const handler = chat.slice(from, to);
  assert(from > 0 && to > from);
  assert(handler.includes("await applyBlockProposal(supa, c.block_id,"));
  assert(handler.includes('.update({ outcome: "accepted"'));
  assert(handler.includes('type: "change_applied", title, scope: null, days: days.map((d) => ({ week: runningWeek(d), day: d.day_num })), items, note_id: noteId, kept: noteId ? horizon : null'));
  // The coach is answered with what the SERVER finds differs in each saved block (owner, 2026-12-19), and told to report from that alone.
  assert(handler.includes("` CHANGED (the saved blocks, compared with what they held before) — ${saved.map((c) =>"));
  assert(handler.includes("from THIS report and nothing else"));
  assert(handler.includes("Say nothing changed on a day or in a block that is not under CHANGED."));
  assert(handler.includes('"SAVED." +'));
  // Blocks the coach listed that already had that work are left out and named to it.
  assert(handler.includes("const same = sameWork(before.stored, c.block);"));
  // Days the writer read and left alone are named to the coach, with the writer's reason.
  assert(handler.includes("NOTHING the request touches on:"));
  // Every way it can fail tells the coach nothing changed.
  for (const fail of ["could not be recorded, so NOTHING was changed", "could not be saved, so NOTHING was changed", "NOTHING was changed: say in request what the athlete wants changed.", "NOTHING was changed: no day was named.", "and found nothing the request touches", "NOTHING was changed or saved"]) {
    assert(handler.includes(fail), fail);
  }
  // No approval event is sent any more.
  assert(!chat.includes('type: "proposal_set"'));
  assert(!/type: "proposal",/.test(handler));
});

Deno.test("undo puts each block back as the log recorded it, leaves a block changed again since, and removes the note", () => {
  const apply = read("../apply-block-edit/index.ts");
  assert(apply.includes('if (action === "undo") {'));
  assert(apply.includes('if (row.outcome !== "accepted")'));
  assert(apply.includes('if (newest?.id !== row.id) { skipped.push({ ai_edit_log_id: row.id, reason: "changed again since" }); continue; }'));
  assert(apply.includes("await applyBlockProposal(supa, row.block_id, row.original as BlockPrescription);"));
  assert(apply.includes('.from("coach_notes").delete().eq("id", noteId).eq("user_id", user.id).eq("source", "coach")'));
  // A kept request with no block changed can be undone on its own.
  assert(apply.includes('const noteOnlyUndo = action === "undo" && typeof body?.note_id === "string" && body.note_id !== "";'));
  assert(apply.includes("if (noteId && (undone.length > 0 || ids.length === 0)) {"));
  // The snapshot Undo restores carries the purpose line and each movement's tag.
  const edit = read("./block-edit.ts");
  assert(edit.includes("{ stimulus_note: block.stimulus_note }"));
  assert(edit.includes("if (m.counts_toward != null) mv.counts_toward = m.counts_toward;"));
});

Deno.test("an old card's Apply still works: one id or a list, every block checked before any is written", () => {
  const apply = read("../apply-block-edit/index.ts");
  const check = apply.indexOf("const owned = await loadOwnedBlock(");
  const write = apply.indexOf("await applyBlockProposal(supa, logRow.block_id");
  assert(check > 0 && write > check);
  assert(apply.includes("requestedIds(body)"));
  assert(apply.includes("decline_ids"));
});

Deno.test("the topic filter reads the latest message in the conversation, not alone: a short answer to the coach's question is not off-topic", () => {
  const chat = read("../chat/index.ts");
  assert(chat.includes(".slice(-6)"), "six messages (three exchanges) of conversation");
  assert(chat.includes("`Recent conversation:\\n${recentTurnsForClassifier}\\n\\nLatest message:\\n${question.substring(0, 500)}`"));
  assert(chat.includes("a reply to the coach's own question, or a continuation of an allowed topic, is 'allow' even when the message on its own names no topic"));
  assert(chat.includes("A latest message that starts a new topic from the block list is still 'block'."));
  // With no conversation yet, the message goes alone, as before.
  assert(chat.includes(": question.substring(0, 500),"));
});

Deno.test("the topic filter runs for FREE accounts only; a paying member's message always reaches the coach", () => {
  const chat = read("../chat/index.ts");
  assert(chat.includes("if (isFreeTier && !workout_id && !engineCoachingMode) {"));
  assert(!chat.includes("\n    if (!workout_id && !engineCoachingMode) {\n      try {\n        const classifyResp"));
  // It classifies a message (a question, a request or a reply), and a request to change training is allowed.
  assert(chat.includes("Classify the user's latest message as either 'allow' or 'block'."));
  assert(chat.includes("any request to change, remove, swap, add or adjust something in their own training"));
  assert(!chat.includes("Classify the user's question as"));
});

Deno.test("a blocked message is recorded, and the coach itself is told what it is for", () => {
  const chat = read("../chat/index.ts");
  assert(chat.includes('event: "chat_topic_blocked",'));
  assert(chat.includes("props: { question: question.substring(0, 300), had_conversation: recentTurnsForClassifier !== \"\" },"));
  assert(chat.includes("WHAT YOU ARE FOR: you coach training, nutrition, recovery and health"));
  assert(chat.includes("A request to change their program, and a reply to a question you asked, are never off-topic."));
  // Every chat gets the scope line.
  assert(/COACH_NOTE_PROMPT \+\s*COACH_SCOPE;/.test(chat));
});

// ── One writer (founder, 2026-11-30: "we can't have multiple writers doing different things") ──

Deno.test("the coach decides what and names the days; the server checks them; the program's writer reads each day whole", () => {
  const chat = read("../chat/index.ts");
  const from = chat.indexOf("if (tu.name !== CHANGE_BLOCKS_TOOL || tu.parse_failed) {");
  const handler = chat.slice(from, chat.indexOf("// Continue the turn: assistant leg", from));
  // The days are the ones the coach named, checked; a day that cannot be reached changes nothing.
  assert(handler.includes("const named = change ? namedDays(editDays, input.days) : { days: [] as ChangeDay[], refused: [] as string[] };"));
  assert(handler.includes("if (named.refused.length > 0) {"));
  assert(handler.includes("cannot be changed (not written yet, already trained, or not in this month)"));
  assert(handler.includes("const days = named.days;"));
  assert(!handler.includes("daysInScope") && !handler.includes("scopeOf("));
  // The named days of a week go to the one writer together, in ONE call per
  // week (2026-12-12); a change that reaches into more than one week is one
  // call per week. No call is made per day.
  assert(handler.includes("loadDaysBlocks(supa, days.map((d) => d.id)),"));
  assert(handler.includes("const weekDays = days.filter((d) => d.week_num === weekNum).map((d) => ({ d, dayBlocks: blocksOf(d) }));"));
  assert(handler.includes("weekNum, monthNum: shown[0].d.month_number ?? 1, days: shown.map((w) => ({ dayNum: w.d.day_num, blocks: w.dayBlocks })) };"));
  assert(handler.includes("let out = await writeDayChange(weekInput);"));
  assert(handler.includes("const weekNums = [...new Set(days.map((d) => d.week_num))];"));
  assert(handler.includes("(await Promise.all(weekNums.map(writeWeek))).flat()"));
  assert(!handler.includes("days.map(writeDay)") && !handler.includes("dayInput"));
  assertEquals(handler.split("writeDayChange(").length, 3);
  // A malformed block sends the week back once, while there is time left to
  // write it again; a block still malformed is not saved.
  assert(handler.includes("if (problems.length > 0 && left >= 60_000) {"));
  assert(handler.includes("const again = await writeDayChange({ ...weekInput, retryProblems: problems, timeoutMs: left });"));
  assert(chat.includes("const WRITER_BUDGET_MS = 330_000;"));
  assert(handler.includes("if (stillMalformed.length > 0 || same) continue;"));
  // Each day takes its own blocks and its own reason from the week's reply.
  assert(handler.includes("changed: out.changed.filter((c) => w.dayBlocks.some((b) => b.id === c.block_id)),"));
  assert(handler.includes('nothing: out.nothing[w.d.day_num] ?? "",'));
  // The writer is told about the member by their file (the month's plan is in it) and their own words. Nothing is passed beside the file.
  assert(handler.includes("memberFile: memberFile.text, memberWords, request: change, period,"));
  assert(!handler.includes("planDay") && !handler.includes("composed"));
  // No block ids come from the coach, and nothing limits a reply to one change.
  for (const gone of ["editsOf(", "changeListProblems(", "block_id as string", "changesMade", "One change per message"]) assert(!handler.includes(gone), gone);
  // The stream is kept open while the writer works.
  assert(handler.includes('controller.enqueue(encoder.encode(": writing\\n\\n"))'));
  assert(chat.includes("YOU SETTLE WHICH DAYS AND FOR HOW LONG; THE PROGRAM'S WRITER DECIDES THE REST"));
  // The coach is no longer told to choose (founder, 2026-12-12).
  for (const gone of ["YOU decide the fix", "come up with the answer", "that is your decision", "Name the replacement when it matters"]) assert(!chat.includes(gone), gone);
  assert(!chat.includes("Each entry in edits REPLACES that block entirely"));
});

// ── One read per message (2026-12-04) ──────────────────────────────────────

Deno.test("the chat, the briefing and the rehearsal read the member record once and nothing else about the member", () => {
  const chat = read("../chat/index.ts");
  assertEquals(chat.split("loadMemberRecord(").length - 1, 1);
  // What it says about the member is written from that record.
  for (const from of [
    "const profileSection = R.profile;",
    "editViewFromRecord(record, openWorkoutId)",
    "memberTextFromRecord(record, {",
  ]) assert(chat.includes(from), from);
  // The sections themselves are written in one place, from the record alone.
  const text = read("./member-record-text.ts");
  for (const from of ["programContextFromRows({", "recentHistoryFromRows(r.recent_training.data,", "recurringNotes(notes)", "r.competition_linked.data", "r.evaluations.data.shown"]) assert(text.includes(from), from);
  for (const own of ["programTextFromRecord(", "recentHistoryFromRows(", "savedRequestsBlock(", "renderSavedEvaluationForCoach(", "buildActivityChatContext(", "buildCompetitionContext("]) assert(!chat.includes(own), `the chat still writes a section itself: ${own}`);
  // The helpers that each read a part of the member for themselves are gone from all three.
  const gone = ["loadMemberProfile(", "loadMemberAccount(", "loadMemberEngine(", "pullProgram(", "loadCoachNotes(", "buildCoachNotesBlock(", "fetchOutsideTraining(",
    "loadEditView(", "buildBlockEditContext(", "fetchAndFormatRecentHistory(", "fetchAndFormatProgramContext(", "reassembleV3WorkoutText(", "pullShownEvaluation(", "fetchTier4Bundle(", "loadArchiveCutoff", "loadTrainedDayLogs("];
  for (const g of gone) assert(!chat.includes(g), `the chat still calls ${g}`);
  const wr = read("../workout-review/index.ts");
  assertEquals(wr.split("loadMemberRecord(").length - 1, 1);
  for (const g of gone) assert(!wr.includes(g), `the briefing still calls ${g}`);
  for (const t of ["profiles", "user_entitlements", "athlete_profiles"]) assert(!wr.includes(`.from("${t}")`), `the briefing still reads ${t}`);
});

Deno.test("the chat no longer asks the database for an access answer it never used", () => {
  // check_user_access only reads (an older subscription_status / gym check);
  // the chat ignored its result. Access is decided from entitlements.
  assert(!read("../chat/index.ts").includes("check_user_access"));
});

Deno.test("the briefing's dry run stops before any limit, any save and any AI call, and needs the service key itself", () => {
  const wr = read("../workout-review/index.ts");
  assert(wr.includes('const dryRun = !!SUPABASE_SERVICE_KEY && token === SUPABASE_SERVICE_KEY && typeof body?.dry_run_user_id === "string" && body.dry_run_user_id !== "";'));
  const stop = wr.indexOf("if (dryRun) {\n      return new Response(JSON.stringify({\n        dry_run: true,");
  assert(stop > 0, "the dry run does not return on its own");
  for (const later of ["if (!isBriefing && usedUp(status.coach)) {", '.insert(insertPayload)', "EdgeRuntime.waitUntil("]) {
    assert(wr.indexOf(later) > stop, `the dry run returns after: ${later}`);
  }
  assert(wr.includes("if (dryRun) {\n      // A dry run never answers from a saved review."));
});
