// deno test supabase/functions/_shared/account-status_test.ts --no-check --allow-read --allow-env
//
// THE ACCOUNT STATUS (2026-12-15): the plan, the Coach, every limited
// allowance and the member's day are worked out in one place. These tests
// hold the rules the founder agreed, and that the functions read them from
// that place instead of deciding for themselves.
import { assert, assertEquals } from "jsr:@std/assert";
import {
  accountStatus, type AccountStatusRows, coachAccountLines, COACH_DAILY_LIMIT, COACH_FREE_LIMIT, HISTORY_MESSAGES, HISTORY_WINDOW_MINUTES,
  memberDay, PLAN_LIST, planNameOf, usagePayload, usedUp,
} from "./account-status.ts";
import { pullAllowanceRows, pullConversation } from "./member-record.ts";

type Any = any;
const src = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
const NOW = new Date("2026-12-15T21:00:00Z");
const rows = (features: string[], over: Partial<AccountStatusRows> = {}): AccountStatusRows => ({
  role: "user", timezone: "America/New_York", features, questionsToday: 0, questionsTotal: 0, standaloneReviewsTotal: 0, ...over,
});

Deno.test("the Coach comes with any Engine or Programming plan, and with the Coach feature", () => {
  for (const f of [["engine"], ["programming"], ["engine", "programming"], ["ai_chat"], ["research_chat", "ai_chat"]]) {
    const s = accountStatus(rows(f), NOW);
    assert(s.plan.coach_access, f.join("+"));
    assertEquals(s.coach.tier, "paid");
    assertEquals(s.coach.limit, COACH_DAILY_LIMIT);
  }
  // The two kinds of account that held a plan without the Coach feature are no exception now.
  assert(accountStatus(rows(["engine", "nutrition"]), NOW).plan.coach_access);
  for (const f of [[], ["nutrition"], ["research_chat"]]) {
    const s = accountStatus(rows(f), NOW);
    assert(!s.plan.coach_access, f.join("+"));
    assertEquals(s.coach.tier, "free");
    assertEquals(s.coach.limit, COACH_FREE_LIMIT);
    assertEquals(s.coach.period, "lifetime");
    assertEquals(s.coach.resets_at, null);
  }
});

Deno.test("the plan has one name, and All Access is Engine and Programming together", () => {
  const name = (f: string[], admin = false) => planNameOf(new Set(f), admin);
  assertEquals(name(["engine", "programming"]), "All Access");
  assertEquals(name(["engine", "programming", "ai_chat", "nutrition", "research_chat"]), "All Access");
  assertEquals(name(["programming", "ai_chat", "nutrition"]), "AI Programming");
  assertEquals(name(["engine", "ai_chat", "nutrition"]), "Year of the Engine");
  assertEquals(name(["research_chat", "ai_chat"]), "AI Research");
  assertEquals(name(["ai_chat"]), "AI Coach");
  assertEquals(name([]), "Free");
  assertEquals(name([], true), "All Access (Admin)");
  // The tier the Coach's instructions are chosen by follows the same features.
  assertEquals(accountStatus(rows(["engine", "programming"]), NOW).plan.tier, "all_access");
  assertEquals(accountStatus(rows(["engine"]), NOW).plan.tier, "engine");
  assertEquals(accountStatus(rows(["programming"]), NOW).plan.tier, "ai_programming");
  assertEquals(accountStatus(rows(["ai_chat"]), NOW).plan.tier, "coach_standalone");
  assertEquals(accountStatus(rows([]), NOW).plan.tier, "free_trial");
});

Deno.test("a free account counts chat questions and standalone reviews, for life; a paid one counts today", () => {
  const free = accountStatus(rows([], { questionsTotal: 1, standaloneReviewsTotal: 1, questionsToday: 9 }), NOW);
  assertEquals([free.coach.used, free.coach.left], [2, 1]);
  assert(!usedUp(free.coach));
  assert(usedUp(accountStatus(rows([], { questionsTotal: 2, standaloneReviewsTotal: 1 }), NOW).coach));
  assertEquals(accountStatus(rows([], { questionsTotal: 7 }), NOW).coach.left, 0);
  const paid = accountStatus(rows(["engine"], { questionsTotal: 400, standaloneReviewsTotal: 30, questionsToday: 19 }), NOW);
  assertEquals([paid.coach.used, paid.coach.left, paid.coach.period], [19, 1, "day"]);
  assert(!usedUp(paid.coach));
  assert(usedUp(accountStatus(rows(["engine"], { questionsToday: 20 }), NOW).coach));
});

Deno.test("no limit ever applies to an admin", () => {
  const s = accountStatus(rows([], { role: "admin", questionsToday: 500, questionsTotal: 9000, allowances: { researchLibraryTotal: 50, researchPapersTotal: 50, researchLibraryToday: 50, researchPapersToday: 50, humanCoachToday: 50 } }), NOW);
  for (const a of [s.coach, s.research_library, s.research_papers, s.human_coach]) {
    assertEquals([a.tier, a.limit, a.left], ["unlimited", null, null]);
    assert(!usedUp(a));
  }
  assert(s.plan.coach_access && s.plan.research_access);
});

Deno.test("research keeps two pools: 3 for life each when free, 20 a day each with the research plan", () => {
  const a = { researchLibraryTotal: 3, researchPapersTotal: 1, researchLibraryToday: 20, researchPapersToday: 4, humanCoachToday: 0 };
  const free = accountStatus(rows(["engine"], { allowances: a }), NOW);
  assertEquals([free.research_library.tier, free.research_library.used, free.research_library.limit], ["free", 3, 3]);
  assert(usedUp(free.research_library));
  assertEquals([free.research_papers.used, free.research_papers.left], [1, 2]);
  for (const f of [["research_chat"], ["engine", "programming"]]) {
    const paid = accountStatus(rows(f, { allowances: a }), NOW);
    assertEquals([paid.research_library.tier, paid.research_library.used, paid.research_library.limit], ["paid", 20, 20]);
    assert(usedUp(paid.research_library));
    assertEquals([paid.research_papers.used, paid.research_papers.left], [4, 16]);
  }
});

Deno.test("a message to a human coach: 2 a day, for everyone but an admin", () => {
  const at = (n: number) => accountStatus(rows([], { allowances: { researchLibraryTotal: 0, researchPapersTotal: 0, researchLibraryToday: 0, researchPapersToday: 0, humanCoachToday: n } }), NOW).human_coach;
  assertEquals([at(1).used, at(1).limit, at(1).left, at(1).period], [1, 2, 1, "day"]);
  assert(!usedUp(at(1)));
  assert(usedUp(at(2)));
});

Deno.test("every day ends at the member's own midnight", () => {
  // 21:00 UTC on 15 Dec is 16:00 in New York (UTC-5): their day began at 05:00 UTC.
  const ny = memberDay("America/New_York", NOW);
  assertEquals([ny.date, ny.starts_at, ny.ends_at], ["2026-12-15", "2026-12-15T05:00:00.000Z", "2026-12-16T05:00:00.000Z"]);
  // The same instant is already 16 Dec in Sydney (UTC+11).
  const syd = memberDay("Australia/Sydney", NOW);
  assertEquals([syd.date, syd.starts_at, syd.ends_at], ["2026-12-16", "2026-12-15T13:00:00.000Z", "2026-12-16T13:00:00.000Z"]);
  // A half-hour zone.
  assertEquals(memberDay("Asia/Kolkata", NOW).starts_at, "2026-12-15T18:30:00.000Z");
  // The day the clocks go forward in New York (8 March 2026) is 23 hours long.
  const spring = memberDay("America/New_York", new Date("2026-03-08T15:00:00Z"));
  assertEquals([spring.starts_at, spring.ends_at], ["2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z"]);
  // No zone on file, or one that is not a zone: UTC, and it says so.
  for (const tz of [null, "", "Not/AZone"]) {
    const d = memberDay(tz, NOW);
    assertEquals([d.timezone, d.timezone_on_file, d.starts_at], ["UTC", false, "2026-12-15T00:00:00.000Z"]);
  }
  // Every daily allowance starts again at that midnight.
  const s = accountStatus(rows(["engine"]), NOW);
  assertEquals(s.coach.resets_at, "2026-12-16T05:00:00.000Z");
  assertEquals(s.human_coach.resets_at, "2026-12-16T05:00:00.000Z");
});

Deno.test("the Coach is given the plan by name and the questions used and left", () => {
  const paid = coachAccountLines(accountStatus(rows(["engine"], { questionsToday: 6 }), NOW));
  assert(paid.includes("PLAN ON FILE: Year of the Engine."), paid);
  assert(paid.includes("After this answer they have 13 left today."), paid);
  // One number only: given "used" and "left" together the Coach subtracted twice.
  assert(!/Used (today )?before/.test(paid), paid);
  const free = coachAccountLines(accountStatus(rows([], { questionsTotal: 1 }), NOW));
  assert(free.includes("This is question 2 of 3.") && free.includes("After this answer they have 1 left."), free);
  // The chat no longer tells the Coach the member is new on every free question.
  const chat = src("../chat/index.ts");
  assert(!chat.includes("first exposure to the coach"));
  assert(chat.includes("coachAccountLines(status)"));
});

Deno.test("the usage block a page reads back carries the same numbers", () => {
  const s = accountStatus(rows(["engine"], { questionsToday: 6 }), NOW);
  assertEquals(usagePayload(s.coach, 1), { tier: "paid", daily_questions: 7, daily_limit: 20, left: 13, unlimited: false, resets_at: "2026-12-16T05:00:00.000Z" });
  assertEquals(usagePayload(accountStatus(rows([], { questionsTotal: 2 }), NOW).coach), { tier: "free", total_questions: 2, free_limit: 3, left: 1 });
});

Deno.test("prices and plan contents are one list", () => {
  assertEquals(PLAN_LIST.map((p) => [p.plan, p.monthly, p.quarterly]), [
    ["programming", "$29.99", "$74.99"], ["all_access", "$49.99", "$119.99"], ["engine", "$29.99", "$74.99"], ["ai_research", "$9.99", "$24.99"], ["coach", "$7.99", "$17.99"],
  ]);
  // Every plan that grants Engine or Programming lists the Coach.
  for (const p of PLAN_LIST) assert(p.includes.includes("AI Coach"), p.plan);
});

/** A stand-in database that records what was asked of it. */
function fake(answers: Record<string, Any>) {
  const asked: Array<{ table: string; calls: Array<[string, Any[]]> }> = [];
  const from = (table: string) => {
    const entry = { table, calls: [] as Array<[string, Any[]]> };
    asked.push(entry);
    const q: Any = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === "then") return (res: Any, rej: Any) => Promise.resolve(answers[table] ?? { data: [], error: null }).then(res, rej);
        return (...args: Any[]) => { entry.calls.push([String(prop), args]); return q; };
      },
    });
    return q;
  };
  return { supa: { from } as Any, asked };
}

Deno.test("the conversation the Coach is given is the stored one: latest exchanges, oldest first, capped", async () => {
  assertEquals(HISTORY_MESSAGES, 10);
  // The database answers newest first.
  const stored = [
    { question: "third?", answer: "Third." },
    { question: "second?", answer: "" }, // never answered: not a turn
    { question: "first?", answer: "First." },
  ];
  const { supa, asked } = fake({ chat_messages: { data: stored, error: null } });
  const turns = await pullConversation(supa, "u1", HISTORY_MESSAGES, "2026-12-15T19:00:00.000Z");
  assertEquals(turns, [
    { role: "user", content: "first?" }, { role: "assistant", content: "First." },
    { role: "user", content: "third?" }, { role: "assistant", content: "Third." },
  ]);
  // Ten messages is five exchanges, for this member, whatever screen they were on.
  const calls = asked[0].calls;
  assert(calls.some(([m, a]) => m === "limit" && a[0] === 5));
  assert(calls.some(([m, a]) => m === "eq" && a[0] === "user_id" && a[1] === "u1"));
  assert(!calls.some(([m, a]) => m === "eq" && a[0] === "context_type"));
  // Only the last two hours: an older exchange is a finished conversation.
  assertEquals(HISTORY_WINDOW_MINUTES, 120);
  assert(calls.some(([m, a]) => m === "gte" && a[0] === "created_at" && a[1] === "2026-12-15T19:00:00.000Z"));
  // A read that fails is an error, not an empty conversation.
  let threw = false;
  try { await pullConversation(fake({ chat_messages: { data: null, error: { message: "down" } } }).supa, "u1", 10, "2026-12-15T19:00:00.000Z"); } catch { threw = true; }
  assert(threw);
});

Deno.test("the research and human-coach counts are read from the member's midnight, in two pools", async () => {
  const { supa, asked } = fake({
    knowledge_conversations: { data: [{ slug: "_library", question_count: 2 }, { slug: "paper-a", question_count: 1 }, { slug: "paper-b", question_count: 3 }], error: null },
    knowledge_events: { data: [{ meta: { library: true } }, { meta: {} }, { meta: null }], error: null },
    coach_messages: { count: 1, error: null },
  });
  const r = await pullAllowanceRows(supa, "u1", "2026-12-15T05:00:00.000Z", "_library");
  assertEquals(r, { researchLibraryTotal: 2, researchPapersTotal: 4, researchLibraryToday: 1, researchPapersToday: 2, humanCoachToday: 1 });
  for (const table of ["knowledge_events", "coach_messages"]) {
    const calls = asked.find((a) => a.table === table)!.calls;
    assert(calls.some(([m, a]) => m === "gte" && a[0] === "created_at" && a[1] === "2026-12-15T05:00:00.000Z"), table);
  }
});

Deno.test("no function decides a plan or a limit for itself", () => {
  const chat = src("../chat/index.ts");
  const review = src("../workout-review/index.ts");
  const research = src("../discuss-paper/index.ts");
  const human = src("../contact-coach/index.ts");
  for (const [name, code] of [["chat", chat], ["workout-review", review], ["discuss-paper", research], ["contact-coach", human]] as const) {
    assert(!/const (FREE|DAILY)_LIMIT = \d/.test(code), `${name} holds its own limit`);
    assert(code.includes("usedUp("), `${name} does not ask the account status`);
  }
  // The day no longer ends at midnight UTC or after a rolling 24 hours.
  assert(!research.includes("setUTCHours(0, 0, 0, 0)"));
  assert(!review.includes("toISOString().slice(0, 10)"));
  assert(!human.includes("24 * 3600_000"));
  // The Coach's access is the status's, with no rule of its own for the Engine day.
  assert(chat.includes("const isFreeTier = !status.plan.coach_access;"));
  assert(!chat.includes("engineDayCoachAccess"));
  assert(!review.includes('has("programming")'));
  // The conversation is read from the stored messages; the browser's copy is not.
  assert(chat.includes("await pullConversation(supa, user.id, HISTORY_MESSAGES, new Date(Date.now() - HISTORY_WINDOW_MINUTES * 60_000).toISOString())"));
  assert(!/history = \[\]/.test(chat));
  // The briefing for a member's own day is not a question; a standalone review is.
  assert(review.includes("if (!isBriefing && usedUp(status.coach))"));
  assert(review.includes('if (!isBriefing) {\n      const { error: countErr } = await supa.rpc("increment_usage"'));
});
