// Build 21: a read that failed is never taken for "nothing there".
import { assert, assertEquals, assertRejects } from "jsr:@std/assert";
import { classifyNotesForReplan } from "./weekly-fill.ts";
import { repoFile } from "./lock-files.ts";

const withFetch = async (reply: () => Promise<Response>, run: () => Promise<void>) => {
  const real = globalThis.fetch, key = Deno.env.get("ANTHROPIC_API_KEY");
  Deno.env.set("ANTHROPIC_API_KEY", "test-key");
  globalThis.fetch = (() => reply()) as typeof fetch;
  try { await run(); } finally {
    globalThis.fetch = real;
    if (key == null) Deno.env.delete("ANTHROPIC_API_KEY"); else Deno.env.set("ANTHROPIC_API_KEY", key);
  }
};
const says = (text: string) => () => Promise.resolve(new Response(JSON.stringify({ content: [{ type: "text", text }] }), { status: 200 }));

Deno.test("the re-plan question: an answer is an answer, a failure is not 'fill'", async () => {
  assertEquals(await classifyNotesForReplan([]), "fill"); // no notes: nothing to ask
  await withFetch(says("replan"), async () => assertEquals(await classifyNotesForReplan(["only three days now"]), "replan"));
  await withFetch(says("Fill"), async () => assertEquals(await classifyNotesForReplan(["more pull-ups"]), "fill"));
  await withFetch(() => Promise.resolve(new Response("down", { status: 500 })), async () => { await assertRejects(() => classifyNotesForReplan(["n"])); });
  await withFetch(() => Promise.reject(new Error("network")), async () => { await assertRejects(() => classifyNotesForReplan(["n"])); });
  await withFetch(says("maybe"), async () => { await assertRejects(() => classifyNotesForReplan(["n"])); });
});

Deno.test("the briefing writes no stand-in profile and refuses on an account it could not read", () => {
  const wr = repoFile("supabase/functions/workout-review/index.ts")!;
  assert(!wr.includes("No profile data"));
  assert(wr.includes('if (R.account!.status === "failed")') && wr.includes("ACCOUNT_UNAVAILABLE"));
  // An empty profile is said in the one place every reader's text is written.
  assert(repoFile("supabase/functions/_shared/member-record-text.ts")!.includes("memberProfileText(profile as MemberProfileRow | null), read: true }"));
});

Deno.test("the chat does not answer an Engine day, or look a day up, from a record it could not read", () => {
  const chat = repoFile("supabase/functions/chat/index.ts")!;
  assert(chat.includes('if (engineCoachingMode && record.sections.engine_detail!.status === "failed")') && chat.includes("ENGINE_UNAVAILABLE"));
  assert(chat.includes('R.program.status !== "failed" && R.trained.status !== "failed"'));
});
