// deno test supabase/functions/_shared/welcome-series_test.ts --no-check --allow-read --allow-env
//
// The welcome series: the wording each person gets, and the rules that decide
// who is sent what. Nothing here sends an email or touches a database.
import { assert, assertEquals } from "jsr:@std/assert";
import { daysSince, joinedAgo, renderWelcome1, renderWelcome2, renderWelcome3, WELCOME_SUBJECTS } from "./welcome-series.ts";
import { repoFile } from "./lock-files.ts";
import { buildRecoveryEmail } from "./checkout-emails.ts";
import { EVAL_FOLLOWUP_SUBJECT, renderEvalFollowup } from "./eval-followup-email.ts";
import { FREE_LIMIT_SUBJECT, renderFreeLimitNoEval, renderFreeLimitWithEval } from "./free-limit-email.ts";

const UNSUB = "https://example.test/unsubscribe?u=1&t=2";
const UNSUB_IN_HTML = UNSUB;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&mdash;/g, "—").replace(/&ndash;/g, "–").replace(/\s+/g, " ");

Deno.test("the subjects are the ones agreed", () => {
  assertEquals(WELCOME_SUBJECTS, {
    welcome_1: "Welcome to The Gains Lab",
    welcome_2: "The free stuff in your account",
    welcome_3: "Quick question",
  });
});

Deno.test("every email greets by first name, signs off as Matt and carries the unsubscribe link", () => {
  for (const render of [renderWelcome1, renderWelcome2, renderWelcome3]) {
    const html = render("Dana", UNSUB);
    assert(html.includes("<p>Hi Dana,</p>"));
    assert(text(html).includes("– Matt"));
    assert(html.includes(`href="${UNSUB_IN_HTML}"`));
    assert(render(null, null).includes("<p>Hi,</p>"));
  }
});

Deno.test("welcome_1 is the founder's text (his rewrite of 2026-12-30), with the evaluation link above the products", () => {
  const html = renderWelcome1("Dana", UNSUB);
  const t = text(html);
  assert(t.includes([
    "Hi Dana, This is Coach Matt. Thanks for joining The Gains Lab.",
    "This is not just another program. It's a training platform with an AI Coach that knows our methodology and delivers personalized coaching in every workout. It's like training with a high-level coach every time.",
    "You can start for free right now. Complete your profile (about five minutes) and run your free evaluation. You'll see your strengths, weaknesses and training priorities, and it's yours to keep whether you train with us or not. Once you've done that, use your three free questions to ask the AI Coach anything about fitness, training, nutrition or recovery.",
    "Get my free evaluation",
    "AI Coach is built into both of our training products:",
    "AI Programming is built around you and updates each week based on your results.",
    "Year of the Engine is our conditioning program, and every training day is calibrated to your performance.",
    "If you have a question for me, just reply here or message me right in the chat. This is an AI platform, but human coaches are just a click away. – Matt",
  ].join(" ")), t);
  // Shorter than the first version: these went.
  for (const gone of ["Before you train", "eight conditioning tracks", "Need more customization", "Your account also includes"]) assert(!t.includes(gone), gone);
  // The evaluation is the only link in the body.
  assertEquals(html.split('style="color:#0074d4').length - 1, 1);
  assert(html.includes("/profile?utm_source=gainslab_email&utm_medium=email&utm_campaign=welcome_1"));
});

Deno.test("welcome_2: the four versions, word for word", () => {
  const ANALYZE = "Our AI Coach will analyze your fitness: strengths, weaknesses and training priorities.";
  const KEEP = "The evaluation is yours to keep. Train with us, or use it to build your own program.";
  const QUESTIONS = `2. Your Free AI Coach Questions Your account comes with three. Not sure what to ask? Try one of these: "Which of my skills should be my top priority?" "I want to lose weight and maintain strength. How should I balance macronutrients?" "I'm on the road this week. Give me three hotel-friendly bodyweight metcons."`;
  const END = "Questions for me? Just reply here. – Matt";
  const STARTED = `You've already started your profile. Finish it and run your free evaluation. It only takes a few minutes (estimates are fine!). ${KEEP}`;
  const body = (facts: { profileStarted?: boolean; questionsUsedUp?: boolean }) => text(renderWelcome2("Dana", UNSUB, facts)).replace(/\s+/g, " ");
  const want = (got: string, parts: string[]) => assert(got.includes(parts.join(" ")), got);
  want(body({}), ["Hi Dana, You have two free tools in your account right now. 1. Your Evaluation", "It takes about five minutes to complete your profile (estimates are fine!).", KEEP, "Get my free evaluation", QUESTIONS, "For maximum benefit, complete your profile first.", END]);
  want(body({ profileStarted: true }), ["Hi Dana, You have two free tools in your account right now. 1. Your Evaluation", STARTED, "Get my free evaluation", QUESTIONS, "For maximum benefit, finish your profile first.", END]);
  want(body({ questionsUsedUp: true }), ["Hi Dana, You still have a free evaluation waiting in your account. Complete your profile and run your free evaluation.", "You don't need perfect numbers, and estimates are fine. It takes about five minutes.", KEEP, "Get my free evaluation", END]);
  want(body({ profileStarted: true, questionsUsedUp: true }), ["Hi Dana, You still have a free evaluation waiting in your account.", STARTED, "Get my free evaluation", END]);
  // Less explanation of the evaluation (founder, 2026-12-30): email 1 says what it shows.
  for (const facts of [{}, { profileStarted: true }, { questionsUsedUp: true }, { profileStarted: true, questionsUsedUp: true }]) assert(!body(facts).includes(ANALYZE));
  // Used all three: not offered them, and no headings for a single item.
  for (const profileStarted of [false, true]) {
    const t = body({ profileStarted, questionsUsedUp: true });
    for (const gone of ["two free tools", "Your Evaluation", "AI Coach Questions", "Not sure what to ask", "For maximum benefit"]) assert(!t.includes(gone), gone);
  }
  assert(!body({ profileStarted: true }).includes("omplete your profile"), "someone who started is not asked to start");
  const html = renderWelcome2("Dana", UNSUB);
  assert(html.includes("/profile?utm_source=gainslab_email&utm_medium=email&utm_campaign=welcome_2"));
  assertEquals(html.split('style="color:#0074d4').length - 1, 1, "the evaluation is the only link");
  const sql = repoFile("supabase/migrations/20261228200000_welcome_series.sql")!;
  assert(sql.includes("(SELECT COUNT(*) FROM chat_messages cm WHERE cm.user_id = au.id) >= 3"));
});

Deno.test("welcome_3 is a short note that ends on a question, with a plain link and no button", () => {
  const html = renderWelcome3("Dana", UNSUB, { daysSinceSignup: 7 });
  const t = text(html);
  assert(t.includes("You joined The Gains Lab a week ago, and I noticed you haven't run your free evaluation yet. It's a comprehensive look at your fitness, and it takes about five minutes to complete."));
  assert(t.includes("If you have a question or something isn't working, just reply and let me know. What can I do to help? – Matt"));
  assert(html.includes('/profile?utm_source=gainslab_email&utm_medium=email&utm_campaign=welcome_3" style="color:#0074d4;text-decoration:underline">run your free evaluation</a>'));
  assert(!html.includes("display:inline-block"), "no button in the quick note");
  const startedHtml = renderWelcome3("Dana", UNSUB, { daysSinceSignup: 7, profileStarted: true });
  const started = text(startedHtml);
  assert(started.includes("You joined The Gains Lab a week ago and started your profile, but you haven't run your free evaluation yet. If you have a question"));
  assert(!started.includes("comprehensive look"));
  assert(startedHtml.includes(">run your free evaluation</a>"));
});

Deno.test("\"a week ago\" is only said while it is true", () => {
  assertEquals(joinedAgo(7), "a week ago");
  assertEquals(joinedAgo(9), "a week ago");
  assertEquals(joinedAgo(10), "over a week ago");
  assertEquals(joinedAgo(undefined), "a week ago");
  assert(text(renderWelcome3(null, null, { daysSinceSignup: 12 })).includes("You joined The Gains Lab over a week ago, and I noticed"));
  const now = new Date("2026-12-28T12:00:00Z");
  assertEquals(daysSince("2026-12-21T11:00:00Z", now), 7);
  assertEquals(daysSince("2026-12-18T13:00:00Z", now), 9);
  assertEquals(daysSince(null, now), undefined);
});

// The rules live in SQL, which this suite cannot run. These hold the lines
// that carry each promise, so a rewrite cannot drop one unseen.
Deno.test("the rules: new signups only, buyers skipped, the 3-day hold, one of each", () => {
  const sql = repoFile("supabase/migrations/20261228200000_welcome_series.sql")!;
  const fn = (name: string) => {
    const from = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    return sql.slice(from, sql.indexOf("REVOKE ALL", from));
  };
  for (const name of ["welcome_1_candidates", "welcome_2_candidates", "welcome_3_candidates"]) {
    const body = fn(name);
    assert(body.includes("au.created_at >= welcome_series_go_live()"), `${name}: new signups only`);
    assert(body.includes("NOT p.email_opt_out"), `${name}: unsubscribes respected`);
    assert(body.includes("p.stripe_customer_id IS NULL"), `${name}: buyers skipped`);
    assert(body.includes("NOT EXISTS (SELECT 1 FROM user_entitlements ue WHERE ue.user_id = au.id)"), `${name}: buyers skipped`);
  }
  for (const name of ["welcome_2_candidates", "welcome_3_candidates"]) {
    const body = fn(name);
    assert(body.includes("es.template_key <> 'welcome_1'") && body.includes("es.sent_at >= now() - interval '3 days'"), `${name}: the 3-day hold, the note aside`);
    assert(body.includes("FROM profile_evaluations pe"), `${name}: no evaluation`);
    assert(!body.includes("FROM chat_messages cm WHERE cm.user_id = au.id)\n"), `${name}: a Coach question does not take them out`);
    assert(!body.includes("NOT EXISTS (SELECT 1 FROM chat_messages"), `${name}: a Coach question does not take them out`);
  }
  assert(fn("welcome_2_candidates").includes("now() - interval '7 days' AND now() - interval '36 hours'"));
  assert(fn("welcome_3_candidates").includes("now() - interval '14 days' AND now() - interval '7 days'"));
  // The old welcome email only reaches accounts from before go-live.
  assert(fn("welcome_nudge_candidates").includes("au.created_at < welcome_series_go_live()"));
  // The note does not delay the three-questions email.
  const freeLimit = sql.slice(sql.indexOf("CREATE FUNCTION public.free_limit_candidates("));
  assert(freeLimit.includes("es.template_key <> 'welcome_1'"));
  // Go-live is written once and never moved by a re-run.
  assert(sql.includes("VALUES ('welcome_series_go_live', now())\nON CONFLICT (key) DO NOTHING;"));
});

Deno.test("the three-questions email points someone with no evaluation to the free evaluation", () => {
  assertEquals(FREE_LIMIT_SUBJECT, "You used all three. Here's what's next");
  const html = renderFreeLimitNoEval("Dana", UNSUB);
  const fresh = text(html);
  assert(fresh.includes("Hi Dana, You've used your three free AI Coach questions. I hope the answers were useful."));
  assert(fresh.includes("You have another free tool waiting: your fitness evaluation. Complete your profile, run your free evaluation, and we'll identify your strengths, weaknesses and training priorities. It takes about five minutes, and it's yours to keep."));
  const started = text(renderFreeLimitNoEval("Dana", UNSUB, { profileStarted: true }));
  assert(started.includes("You have another free tool waiting: your fitness evaluation. You've already started your profile. Finish it, run your free evaluation, and we'll identify your strengths, weaknesses and training priorities. It only takes a few minutes, and it's yours to keep."));
  for (const t of [fresh, started]) {
    assert(t.includes("As a reminder, AI Coach is built into both of our training plans, so you can ask questions and get personalized coaching as you train. See real training examples . – Matt"));
    assert(t.indexOf("Get my free evaluation") < t.indexOf("As a reminder"));
  }
  assert(html.includes("/profile?utm_source=gainslab_email&utm_medium=email&utm_campaign=free_limit_nudge"));
  assert(html.includes("/examples?utm_source=gainslab_email&utm_medium=email&utm_campaign=free_limit_nudge"));
  assert(html.includes(`href="${UNSUB_IN_HTML}"`));
});

Deno.test("the three-questions email quotes the evaluation back to someone who has finished one", () => {
  const html = renderFreeLimitWithEval("Dana", UNSUB, { headline: "Strong engine, <limited> by gymnastics." });
  const t = text(html);
  assert(t.includes("Hi Dana, You've used your three free AI Coach questions and completed your evaluation. Here's what it said:"));
  assert(html.includes("&ldquo;Strong engine, &lt;limited&gt; by gymnastics.&rdquo;"), "the verdict is quoted and escaped");
  assert(t.includes("On a training plan, your AI Coach uses your evaluation to personalize your coaching. It's like having a high-level coach by your side every time you train."));
  assert(t.includes("AI Programming and Year of the Engine both include AI Coach, and each is $29.99 a month. See the plans – Matt"));
  assert(html.includes("/pricing?utm_source=gainslab_email&utm_medium=email&utm_campaign=free_limit_nudge"));
  assert(html.includes(`href="${UNSUB_IN_HTML}"`));
  // No verdict to quote: a link to the evaluation instead, and no empty quote.
  for (const headline of [null, undefined, "  "]) {
    const bare = renderFreeLimitWithEval("Dana", UNSUB, { headline });
    assert(text(bare).includes("You've used your three free AI Coach questions and completed your evaluation. You can read it here . On a training plan"));
    assert(!bare.includes("Here's what it said") && !bare.includes("&ldquo;"));
    assert(bare.includes("/profile?evaluation=1&utm_source=gainslab_email&utm_medium=email&utm_campaign=free_limit_nudge"));
  }
});

Deno.test("the three-questions email: the rule says who has an evaluation, and the sender goes by it", () => {
  const sql = repoFile("supabase/migrations/20261228200000_welcome_series.sql")!;
  const from = sql.indexOf("CREATE FUNCTION public.free_limit_candidates(");
  const body = sql.slice(from, sql.indexOf("REVOKE ALL", from));
  assert(body.includes("has_evaluation boolean, profile_started boolean"));
  assert(body.includes("pe.initiated_by = 'user' AND pe.status = 'complete'"));
  const fn = repoFile("supabase/functions/lifecycle-nudges/index.ts")!;
  const pick = fn.slice(fn.indexOf("async function freeLimitMail"), fn.indexOf("async function runSweep"));
  assert(pick.includes("if (c.has_evaluation === false)"));
  assert(pick.indexOf("if (c.has_evaluation !== true)") < pick.indexOf("renderFreeLimitWithEval("), "nobody is told they finished an evaluation unless the rule says so");
  assert(pick.includes("pullShownEvaluation(supa, c.user_id, await pullArchivedAt(supa, c.user_id))"), "the verdict comes from the one read");
});

Deno.test("the evaluation follow-up quotes the verdict, names the plans and the price, and shows the examples", () => {
  assertEquals(EVAL_FOLLOWUP_SUBJECT, "Your evaluation, and what to do with it");
  const html = renderEvalFollowup("Dana", UNSUB, { headline: "Strong engine, <limited> by gymnastics." });
  const t = text(html);
  assert(t.includes("Hi Dana, Your evaluation is done, and this was the verdict:"));
  assert(html.includes("&ldquo;Strong engine, &lt;limited&gt; by gymnastics.&rdquo;"), "the verdict is quoted and escaped");
  assert(t.includes("An evaluation you don't act on is just interesting reading. The value comes from training built on it."));
  assert(t.includes("AI Programming is built around your strengths, weaknesses and goals, and adjusts each week based on your results."));
  assert(t.includes("Year of the Engine is for athletes who want to focus on conditioning, with every session personalized to your performance."));
  assert(t.includes("Both are $29.99 a month and include AI Coach, which knows your evaluation and your training. See real training examples Not sure which one fits? Just reply and I'll help you choose. – Matt"));
  assert(html.includes("/examples?utm_source=gainslab_email&utm_medium=email&utm_campaign=eval_followup"));
  for (const page of ["/features/programs", "/features/engine"]) assert(html.includes(page + "?utm_source=gainslab_email&utm_medium=email&utm_campaign=eval_followup"), "each plan name links to its own page");
  assert(!html.includes("/checkout"), "a curious click must not start the checkout-recovery funnel");
  assert(html.includes(`href="${UNSUB_IN_HTML}"`));
  // No verdict to quote: a link to the evaluation instead, and no empty quote.
  for (const headline of [null, undefined, "  "]) {
    const bare = renderEvalFollowup("Dana", UNSUB, { headline });
    assert(text(bare).includes("Hi Dana, Your evaluation is done, and you can read it here . An evaluation you don't act on"));
    assert(!bare.includes("this was the verdict") && !bare.includes("&ldquo;"));
    assert(bare.includes("/profile?evaluation=1&utm_source=gainslab_email&utm_medium=email&utm_campaign=eval_followup"));
  }
});

Deno.test("the evaluation follow-up waits 3 days after the three-questions email, and is not lost by waiting", () => {
  const sql = repoFile("supabase/migrations/20261228200000_welcome_series.sql")!;
  const from = sql.indexOf("CREATE OR REPLACE FUNCTION public.eval_followup_candidates(");
  const body = sql.slice(from, sql.indexOf("REVOKE ALL", from));
  assert(body.includes("es.template_key = 'free_limit_nudge'") && body.includes("es.sent_at >= now() - interval '3 days'"));
  assert(body.includes("ev.last_eval >= now() - interval '7 days'"), "everyone else keeps the 7-day ceiling");
  assert(body.includes("es.sent_at BETWEEN ev.last_eval + interval '4 days' AND ev.last_eval + interval '7 days'"));
  assert(body.includes("now() - interval '11 days' AND now() - interval '24 hours'"));
});

Deno.test("checkout recovery: the founder's wording, the way back to checkout, and what is already saved", () => {
  const { subject, html } = buildRecoveryEmail("programming", UNSUB, { firstName: "Dana" });
  assertEquals(subject, "Still thinking about AI Programming?");
  const t = text(html);
  assert(t.includes("Hi Dana, I saw you were checking out AI Programming. No pressure here. I just wanted to make sure nothing got in your way. Pick up where you left off If you're still deciding,"), "neither a profile nor an evaluation: no extra line");
  assert(!t.includes("Pay without Link") && !t.includes("asked you for a code"), "the payment-code tip is gone (founder, 2026-12-29)");
  assert(t.includes("If you're still deciding, take a look at some real training examples from our athletes . Questions about the program? Just reply. It comes straight to me. – Matt"));
  assert(html.includes("/checkout?plan=programming&interval=monthly&utm_source=gainslab_email&utm_medium=email&utm_campaign=checkout_recovery"));
  assert(html.includes("/examples?utm_source=gainslab_email&utm_medium=email&utm_campaign=checkout_recovery"));
  assert(html.includes(`href="${UNSUB_IN_HTML}"`));

  const line = (plan: string, facts: { evaluationDone?: boolean; profileStarted?: boolean }) => text(buildRecoveryEmail(plan, UNSUB, facts).html);
  const TRAINING = "Your evaluation is saved, and your training will build on it.";
  const COACH = "Your evaluation is saved, and your AI Coach will use it to personalize your coaching.";
  const PROFILE = "Your profile is saved, so you can continue to your evaluation anytime.";
  assert(line("programming", { evaluationDone: true, profileStarted: true }).includes(`got in your way. ${TRAINING} Pick up`));
  assert(line("all_access", { evaluationDone: true }).includes(TRAINING));
  assert(line("engine", { evaluationDone: true, profileStarted: true }).includes(`got in your way. ${COACH} Pick up`));
  assert(line("engine", { profileStarted: true }).includes(`got in your way. ${PROFILE} Pick up`));
  for (const saved of [TRAINING, COACH, PROFILE]) assert(!line("engine", {}).includes(saved));

  // The Engine goes by its plain name here, and someone we cannot name is still greeted.
  const engine = buildRecoveryEmail("engine", null);
  assertEquals(engine.subject, "Still thinking about Year of the Engine?");
  assert(text(engine.html).includes("Hi, I saw you were checking out Year of the Engine."));
  assert(!engine.html.includes("AI Year of the Engine"));
});

Deno.test("checkout recovery reads what is saved through the member record, and still sends if it cannot", () => {
  const fn = repoFile("supabase/functions/stripe-webhook/index.ts")!;
  const from = fn.indexOf('case "checkout.session.expired"');
  const body = fn.slice(from, fn.indexOf("break;\n      }\n", fn.indexOf("buildRecoveryEmail(plan", from)));
  assert(body.includes("await pullProfileRow(supa, userId)") && body.includes("await pullShownEvaluation(supa, userId, archivedAtOf(profile))"));
  assert(body.includes("checkout_recovery_record_unread"));
  assert(body.indexOf("if (prof?.email_opt_out) break;") < body.indexOf("buildRecoveryEmail(plan"), "unsubscribes are still honored first");
});

Deno.test("new accounts only: an account from before go-live gets none of the six swept emails; the checkout reminder reaches it for a later checkout", () => {
  const sql = repoFile("supabase/migrations/20261228200000_welcome_series.sql")!;
  const rule = (name: string) => {
    const from = Math.max(sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`), sql.indexOf(`CREATE FUNCTION public.${name}(`));
    return sql.slice(from, sql.indexOf("REVOKE ALL", from));
  };
  for (const name of ["welcome_1_candidates", "welcome_2_candidates", "welcome_3_candidates", "free_limit_candidates", "eval_followup_candidates"]) {
    assert(rule(name).includes("au.created_at >= welcome_series_go_live()"), name);
  }
  const fn = repoFile("supabase/functions/stripe-webhook/index.ts")!;
  const from = fn.indexOf('case "checkout.session.expired"');
  const body = fn.slice(from, fn.indexOf("buildRecoveryEmail(plan", from));
  assert(body.includes('await supa.rpc("welcome_series_go_live")'));
  assert(body.includes("if (!(openedAt >= goLiveAt)) break;"), "no checkout opened before go-live, whoever opened it");
  assert(body.indexOf("const userId: string | null = sessionUserId ?? prof?.id ?? null;") < body.indexOf("getUserById(userId)"), "a signed-out checkout is judged by the account its address belongs to");

  // Older accounts (2026-12-31): the reminder goes to them too, but only for
  // a checkout opened after that was switched on. An old account is no
  // longer turned away outright.
  assert(!body.includes("if (createdAt < goLiveAt) break;"));
  const older = body.slice(body.indexOf("if (createdAt < goLiveAt) {"));
  assert(older.startsWith("if (createdAt < goLiveAt) {"), "an older account takes the second check");
  assert(older.includes('await supa.rpc("checkout_reminder_all_accounts_go_live")'));
  assert(older.includes("if (!(openedAt >= allAccountsAt)) break;"), "a checkout an older account left before the switch-on gets nothing");
  for (const tag of ["checkout_recovery_go_live_unread", "checkout_recovery_account_unread", "checkout_recovery_all_accounts_unread"]) assert(body.includes(tag), "unreadable means nothing is sent, and says so");
  assert(/allAccountsError \|\| Number\.isNaN\(allAccountsAt\)\) \{\n[^\n]*\n\s*break;/.test(older), "an unreadable switch-on moment sends nothing");

  // The switch-on moment is the moment the migration is applied, written once.
  const later = repoFile("supabase/migrations/20261231100000_resend_unsubscribes_checkout_reminder.sql")!;
  assert(later.includes("VALUES ('checkout_reminder_all_accounts_go_live', now())\nON CONFLICT (key) DO NOTHING;"));
  assert(later.includes("REVOKE ALL ON FUNCTION public.checkout_reminder_all_accounts_go_live() FROM public, anon, authenticated;"));
});

Deno.test("a buyer gets none of the seven emails, by every way a buyer can be seen", () => {
  const sql = repoFile("supabase/migrations/20261228200000_welcome_series.sql")!;
  const rule = (name: string) => {
    const from = Math.max(sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`), sql.indexOf(`CREATE FUNCTION public.${name}(`));
    return sql.slice(from, sql.indexOf("REVOKE ALL", from));
  };
  for (const name of ["welcome_1_candidates", "welcome_2_candidates", "welcome_3_candidates", "free_limit_candidates", "eval_followup_candidates"]) {
    const body = rule(name);
    assert(body.includes("p.stripe_customer_id IS NULL"), `${name}: ever paid`);
    assert(body.includes("FROM user_entitlements ue"), `${name}: holds a plan`);
    assert(body.includes("lower(ca.email) = lower(p.email)"), `${name}: a checkout under their address, not only their account`);
  }
  assert(rule("free_limit_candidates").includes("ca.status IN ('completed', 'claimed')"));
  // Checkout recovery, in the webhook: the account is found by address when
  // the checkout was signed out, and a buyer is left out four ways.
  const fn = repoFile("supabase/functions/stripe-webhook/index.ts")!;
  const from = fn.indexOf('case "checkout.session.expired"');
  const body = fn.slice(from, fn.indexOf("buildRecoveryEmail(plan", from));
  assert(body.includes("whose.ilike(\"email\","), "a signed-out checkout is matched to its account");
  assert(body.includes("if (prof?.stripe_customer_id) break;"));
  assert(body.includes('.from("user_entitlements")') && body.includes("if ((entitled ?? 0) > 0) break;"));
  assert(body.includes('.in("status", ["completed", "claimed"])') && body.includes("if ((boughtCount ?? 0) > 0) break;"));
  assert(body.includes("email.ilike.${emailQuoted}"));
  assert(body.includes("if (prof?.email_opt_out) break;"));
});

Deno.test("no duplicates: every automatic email is claimed before it is sent, and the send is idempotent", () => {
  const fn = repoFile("supabase/functions/lifecycle-nudges/index.ts")!;
  const once = fn.slice(fn.indexOf("async function sendOnce("), fn.indexOf("/** Eval follow-up sweep:"));
  assert(once.indexOf('status: "queued"') > 0 && once.indexOf('status: "queued"') < once.indexOf("sendViaResend("), "the row is written before the send");
  assert(once.includes('if (claimError.code === "23505") return "taken";'));
  assert(once.includes("sendViaResend(c.email, subject, html, `${templateKey}/${c.user_id}`)"));
  // Every sweep sends through it, and nothing in the file sends a member an email any other way.
  assertEquals(fn.split("await sendOnce(supa, c, ").length - 1, 3);
  assertEquals(fn.split("sendViaResend(").length - 1, 2, "sendOnce, and the founder's alert");
  assert(!fn.includes("logEmailSend"));

  const sql = repoFile("supabase/migrations/20261228200000_welcome_series.sql")!;
  assert(sql.includes("WHERE template_key IN ('welcome_1', 'welcome_2', 'welcome_3')\n    AND status <> 'failed';"));
  assert(sql.includes("WHERE template_key IN ('free_limit_nudge', 'eval_followup')\n    AND status <> 'failed'\n    AND sent_at >= TIMESTAMPTZ '2026-12-29 00:00:00+00';"));

  const shared = repoFile("supabase/functions/_shared/checkout-emails.ts")!;
  assert(shared.includes('...(idempotencyKey ? { "Idempotency-Key": idempotencyKey.slice(0, 256) } : {}),'));
});

Deno.test("checkout recovery goes once per person, by account and by address, even if two events arrive together", () => {
  const fn = repoFile("supabase/functions/stripe-webhook/index.ts")!;
  const from = fn.indexOf('case "checkout.session.expired"');
  const body = fn.slice(from, fn.indexOf("[webhook] recovery email", from));
  const claim = body.indexOf('.from("checkout_recovery_claims").insert(');
  assert(claim > 0 && claim < body.indexOf("sendViaResend(to, subject, html"), "claimed before sending");
  assert(body.includes("const claims = [`email:${to.trim().toLowerCase()}`, ...(userId ? [`user:${userId}`] : [])];"));
  assert(body.slice(claim, body.indexOf("sendViaResend(to, subject, html")).includes("break;"), "a refused claim sends nothing");
  assert(body.includes("sendViaResend(to, subject, html, `checkout_recovery/${to.trim().toLowerCase()}`)"));
  assert(body.includes('.from("checkout_recovery_claims").delete().in("identity", claims)'), "a failed send gives the claim back");
  const sql = repoFile("supabase/migrations/20261228200000_welcome_series.sql")!;
  assert(sql.includes("CREATE TABLE IF NOT EXISTS checkout_recovery_claims (\n  identity   text PRIMARY KEY,"));
  assert(!sql.includes("recovery_sent_at"));
});

// Where each link lands (founder, 2026-12-29): a page that does the thing the
// link says. "Read it" opens the evaluation; a plan's name goes to that
// plan's page; anything that says "plans" or picks up a checkout for a plan
// with no buy button of its own goes to pricing.
Deno.test("links: each one lands where its words say", () => {
  const tag = (c: string) => `utm_source=gainslab_email&utm_medium=email&utm_campaign=${c}`;
  const at = (html: string, label: string) => {
    const m = html.match(new RegExp(`href="https://www\\.thegainslab\\.com([^"]*)"[^>]*>${label}<`));
    assert(m, `no link "${label}"`);
    return m![1];
  };
  const four = renderFreeLimitNoEval("Dana", UNSUB, {});
  assertEquals(at(four, "Get my free evaluation"), `/profile?${tag("free_limit_nudge")}`);
  assertEquals(at(four, "See real training examples"), `/examples?${tag("free_limit_nudge")}`);
  const five = renderFreeLimitWithEval("Dana", UNSUB, {});
  assertEquals(at(five, "You can read it here"), `/profile?evaluation=1&${tag("free_limit_nudge")}`);
  assertEquals(at(five, "See the plans"), `/pricing?${tag("free_limit_nudge")}`);
  const six = renderEvalFollowup("Dana", UNSUB, {});
  assertEquals(at(six, "you can read it here"), `/profile?evaluation=1&${tag("eval_followup")}`);
  assertEquals(at(six, "AI Programming"), `/features/programs?${tag("eval_followup")}`);
  assertEquals(at(six, "Year of the Engine"), `/features/engine?${tag("eval_followup")}`);
  assertEquals(at(six, "See real training examples"), `/examples?${tag("eval_followup")}`);
  const button = (plan: string, interval?: string) => at(buildRecoveryEmail(plan, UNSUB, { interval }).html, "Pick up where you left off");
  // Back to checkout itself, for the plan and billing period they had picked.
  for (const plan of ["programming", "engine", "all_access"]) {
    assertEquals(button(plan), `/checkout?plan=${plan}&interval=monthly&${tag("checkout_recovery")}`);
    assertEquals(button(plan, "quarterly"), `/checkout?plan=${plan}&interval=quarterly&${tag("checkout_recovery")}`);
  }
  // /checkout only opens those three; anything else is bought from pricing.
  for (const plan of ["coach", "nutrition", "coach_nutrition", "something_new"]) {
    assertEquals(button(plan), `/pricing?${tag("checkout_recovery")}`);
  }
  assert(Deno.readTextFileSync(new URL("../stripe-webhook/index.ts", import.meta.url)).includes("interval: attempt?.billing_interval ?? null"));
  assert(Deno.readTextFileSync(new URL("../../../src/pages/CheckoutRedirectPage.tsx", import.meta.url)).includes("const VALID_PLANS = ['programming', 'engine', 'all_access'] as const;"));
  // Signed out, /profile keeps the link's ending through sign-in.
  const app = Deno.readTextFileSync(new URL("../../../src/App.tsx", import.meta.url));
  assert(app.includes("`/auth?next=${encodeURIComponent('/profile' + search)}`"));
});

// The look (founder, 2026-12-30): these read like the notes the founder
// writes by hand in the admin composer. No buttons; every link blue and
// underlined, the main one bold on its own line; the composer's column, and
// the small gray footer kept.
Deno.test("format: a personal note like the composer's, with underlined links and no buttons", () => {
  const all = [
    renderWelcome1("Dana", UNSUB), renderWelcome2("Dana", UNSUB, {}), renderWelcome3("Dana", UNSUB, {}),
    renderFreeLimitNoEval("Dana", UNSUB, {}), renderFreeLimitWithEval("Dana", UNSUB, { headline: "Strong engine." }), renderFreeLimitWithEval("Dana", UNSUB, {}),
    renderEvalFollowup("Dana", UNSUB, { headline: "Strong engine." }), renderEvalFollowup("Dana", UNSUB, {}),
    buildRecoveryEmail("engine", UNSUB, { firstName: "Dana" }).html, buildRecoveryEmail("engine", null, {}).html,
  ];
  const composer = Deno.readTextFileSync(new URL("../admin-send-email/index.ts", import.meta.url));
  const shell = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0; color: #1a1a1a; line-height: 1.6;">`;
  assert(composer.includes(shell), "the composer's own shell, character for character");
  for (const html of all) {
    assert(html.startsWith(shell));
    assert(!html.includes("background:#0074d4") && !html.includes("border-radius"), "no button");
    const links = [...html.matchAll(/<a href="[^"]*" style="([^"]*)">/g)].map((m) => m[1]);
    const body = links.filter((st) => st !== "color:#9a9890");
    assert(body.length >= 1);
    for (const st of body) assert(st === "color:#0074d4;text-decoration:underline" || st === "color:#0074d4;text-decoration:underline;font-weight:700", st);
    assert(body.filter((st) => st.endsWith("font-weight:700")).length <= 1, "one main link at most");
  }
  const main = (html: string) => html.match(/<p><a href="[^"]*" style="color:#0074d4;text-decoration:underline;font-weight:700">([^<]*)<\/a><\/p>/)?.[1];
  assertEquals(main(all[0]), "Get my free evaluation");
  assertEquals(main(all[4]), "See the plans");
  assertEquals(main(all[6]), "See real training examples");
  assertEquals(main(all[8]), "Pick up where you left off");
  assertEquals(main(all[2]), undefined, "email 3 keeps its one link inside the sentence");
  // Footer: the small gray one every automatic email has always carried.
  assert(all[0].includes(` · <a href="${UNSUB}" style="color:#9a9890">unsubscribe</a><br>`));
  assert(!all[9].includes("unsubscribe") && all[9].includes("The Gains Lab · "));
});
