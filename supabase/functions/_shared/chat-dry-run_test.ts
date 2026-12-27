/**
 * chat-dry-run_test.ts — the chat's dry-run mode saves nothing, and its
 * stream is read the way the app reads it.
 *
 * Founder, 2026-11-30: "testing needs to mirror what users do and test
 * everything." The dry run is the real chat function with every save skipped.
 */
import { assert, assertEquals } from "jsr:@std/assert";
import { readChatEvents } from "./chat-dry-run.ts";

const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));

Deno.test("the stream is read as the app reads it: the coach's words in order, and the events", () => {
  const sse = [
    { type: "sources", sources: [] },
    { type: "delta", text: "On it." },
    { type: "change_applied", items: [{ ai_edit_log_id: "dry-run-b1" }], kept: null },
    { type: "dry_run_change", scope: "today", listed: [{ where: "Week 1 Day 1 metcon" }] },
    { type: "delta", text: "Done. " },
    { type: "delta", text: "Sit-ups are in." },
    { type: "done" },
  ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + ": writing\n\nnot an event\n";
  const out = readChatEvents(sse);
  assertEquals(out.reply, "On it.\n\nDone. Sit-ups are in.");
  assertEquals(out.byType("dry_run_change").length, 1);
  assertEquals(out.byType("change_applied").length, 1);
  assertEquals(out.byType("error"), []);
});

Deno.test("a dry run is only for a caller holding the service key itself; nothing is read out of an unverified token", () => {
  const chat = read("../chat/index.ts");
  assert(chat.includes('const dryRun = !!SUPABASE_SERVICE_KEY && token === SUPABASE_SERVICE_KEY && typeof body?.dry_run_user_id === "string" && body.dry_run_user_id !== "";'));
  assert(!chat.includes("atob("), "the chat function must not decode a token it has not verified");
  assert(chat.includes("await supa.auth.admin.getUserById(body.dry_run_user_id)"));
});

Deno.test("a dry run skips every save the chat makes", () => {
  const chat = read("../chat/index.ts");
  // Every write to a table, a counter or a cache in the chat function, and the guard on each.
  const guards: Array<[string, string]> = [
    ['await supa.from("app_events").insert({', 'if (!dryRun) await supa.from("app_events").insert({'],
    ['event: "coach_error"', 'const res = dryRun ? { error: null } : await supa.from("app_events").insert({ user_id: user.id, event: "coach_error"'],
    ['.from("profile_update_proposals")', '? { data: { id: "dry-run" }, error: null }'],
    ['.from("ai_edit_log")\n                  .insert(', "if (dryRun) {\n                for (const c of changedBlocks) idOf.set(c.block_id, `dry-run-${c.block_id}`);\n              } else if (changedBlocks.length > 0) {"],
    ["await applyBlockProposal(supa, c.block_id,", "if (dryRun) { saved.push(c); continue; }"],
    ["refreshChangedMetconsInBackground(\n", "if (!dryRun) refreshChangedMetconsInBackground("],
    ['.from("coach_notes")\n                  .insert({', "if (keepIt && horizon && !dryRun) {"],
    ['.from("chat_messages")\n            .insert({', "const { data: msgRow } = dryRun ? { data: null } : await supa"],
    ['.insert({ user_id: user.id, question, answer: fixed.answer,', "const { data: saved, error: saveErr } = dryRun ? { data: null, error: null } : await supa"],
    ['supa.rpc("increment_usage"', 'if (!dryRun) await supa.rpc("increment_usage"'],
    ['supa.from("engine_coach_cache").upsert({', "if (cacheKey && fullAnswer && !dryRun) {"],
  ];
  for (const [write, guard] of guards) {
    assert(chat.includes(write), `write not found: ${write}`);
    assert(chat.includes(guard), `no dry-run guard for: ${write}`);
  }
  // Nothing was added without a guard: these are all the writes in the file.
  const writes = (chat.match(/\.(insert|upsert|delete)\(|\.update\(\{|supa\.rpc\("increment_usage"/g) ?? []).length;
  assertEquals(writes, 11, "a save was added to the chat function: guard it for the dry run and count it here");
  // The athlete's file is built without saving a new version of it.
  assert(chat.includes("{ readOnly: dryRun }"));
  assert(read("./build-writer-payload.ts").includes("if (!options.readOnly) {\n      const persisted = await persistAthleteModel("));
  // The member is neither stopped by their message limit nor charged for it.
  assert(chat.includes("if (usedUp(status.coach) && !dryRun) {"));
});

Deno.test("a dry run sends back what would have been saved: the days read, each block before and after, and the request it would keep", () => {
  const chat = read("../chat/index.ts");
  for (const field of ['type: "dry_run_change"', "request_to_keep: request || null", "would_keep: noteId ? horizon : null", "request: change,", "days_read: days.map(dayName),", "before: before.stored, after: c.block", "listed: dryListed,"]) {
    assert(chat.includes(field), field);
  }
  // The tool that runs it calls the real chat function with the service key.
  const tool = read("../metcon-dry-run/index.ts");
  // The live chat, or with "preview": true the same code deployed as chat-preview.
  assert(tool.includes('const chatFunction = body.preview === true ? "chat-preview" : "chat";'));
  assert(tool.includes("fetch(`${SUPABASE_URL}/functions/v1/${chatFunction}`"));
  assertEquals(Deno.readTextFileSync(new URL("../chat-preview/index.ts", import.meta.url)).split("\n").filter((l) => l.startsWith("import ")), ['import "../chat/index.ts";']);
  assert(tool.includes("dry_run_user_id: userId,"));
});
