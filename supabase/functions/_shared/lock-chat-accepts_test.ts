// deno test supabase/functions/_shared/lock-chat-accepts_test.ts --no-check --allow-read --allow-env
//
// THE LOCK, part 2 of 6: what the chat takes from the browser.
//
// Everything the coach knows about a member comes from the member record.
// The browser may send only what cannot come from there: the question, which
// day or workout is open, and the machine and unit just picked on an Engine
// day (the allowed exceptions, agreed 2026-12-15).
//
// This test reads the chat function and lists every field it takes from the
// request. The list is written here. A NEW field fails: a member fact must
// not arrive from a page. A field that is GONE fails until it is taken off
// the list, so the list only gets shorter.
import { assertEquals } from "jsr:@std/assert";
import { repoFile } from "./lock-files.ts";
import { fieldsTakenFromBody } from "./lock-scan.ts";

/** Allowed for good: none of these is a stored fact about the member. */
const ALLOWED = [
  "question", // what they asked
  "source_filter", // which library sections to search
  "workout_id", // which program day is open
  "engine_sequence_position", // which Engine day is open
  "engine_modality", // the machine they just picked
  "engine_units", // the unit they just picked
  "first_on_screen", // yes or no: is this the first message on the screen (decides the saved quick answers); no conversation is sent
];

/** STILL TO FIX. Each goes when the server supplies it instead. */
const TO_REMOVE = [
  "history", // never read: only counted, for the same yes or no, from app copies not yet reloaded (the pages stopped sending it 2026-12-19)
  "engine_program_day", // the old name for the open Engine day, kept for app copies not yet reloaded
];

/** The test rig's own switches. Honoured only with the service key; no page can send them. */
const TEST_RIG = ["dry_run_user_id", "dry_run_prompt_only", "dry_run_omit", "dry_run_thinking", "dry_run_stop_at_days"];

Deno.test("the chat takes nothing from the browser beyond the listed fields", () => {
  const taken = fieldsTakenFromBody(repoFile("supabase/functions/chat/index.ts")!);
  const listed = [...ALLOWED, ...TO_REMOVE, ...TEST_RIG].sort();
  assertEquals(taken.filter((f) => !listed.includes(f)), [], "NEW: the chat takes a field from the browser that is not on the list. A fact about a member comes from the member record, never from a page.");
  assertEquals(listed.filter((f) => !taken.includes(f)), [], "GONE: the chat no longer takes these. Remove them from the list in this file.");
  // Where it started (2026-12-15, main 77198d4): 4 still to remove.
  assertEquals(TO_REMOVE.length <= 4, true, "the list of fields still to remove only gets shorter");
});

Deno.test("the test rig's switches do nothing without the service key", () => {
  const chat = repoFile("supabase/functions/chat/index.ts")!;
  // The dry run is decided from the service key and the member id together, before anything else reads a switch.
  const decided = chat.indexOf("const dryRun =");
  assertEquals(decided > 0, true);
  const line = chat.slice(decided, chat.indexOf("\n", decided));
  assertEquals(/SERVICE|service/.test(chat.slice(decided - 600, decided + 400)), true, "the dry run is no longer tied to the service key: " + line);
});

Deno.test("the check itself: a field added to the request is found, however it is read", () => {
  const before = "const { question, history = [], workout_id } = body;";
  assertEquals(fieldsTakenFromBody(before), ["history", "question", "workout_id"]);
  // Unpacked with the others.
  assertEquals(fieldsTakenFromBody("const { question, history = [], workout_id, bodyweight } = body;").includes("bodyweight"), true);
  // Read straight off the body, with or without the question mark.
  assertEquals(fieldsTakenFromBody(before + "\nconst kg = body.bodyweight;").includes("bodyweight"), true);
  assertEquals(fieldsTakenFromBody(before + "\nif (body?.time_trial_pace) {}").includes("time_trial_pace"), true);
  // Taken out again: gone from the list.
  assertEquals(fieldsTakenFromBody(before).includes("bodyweight"), false);
});
