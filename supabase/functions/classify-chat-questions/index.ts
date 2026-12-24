/**
 * classify-chat-questions — nightly AI labeling of chat questions.
 *
 * Reads chat_messages that have no chat_question_insights row yet, classifies
 * them in batches with Haiku against the fixed broad taxonomy (see the
 * 20260718000000 migration), and inserts one insights row per message.
 * Everything downstream (topic trends, feature-request feed, review queue,
 * weekly digest) is plain SQL over the labeled rows.
 *
 * Batching: BATCH_SIZE questions per Claude call (one JSON array in/out),
 * up to max_batches calls per invocation (default 5 → ~100 messages/run,
 * well inside the edge wall-clock). The nightly volume fits one batch;
 * the historical BACKFILL is the same function invoked repeatedly until
 * `remaining` hits 0 (each response reports it).
 *
 * Themes (2026-12-23): each question also gets a finer THEME (what the member
 * wants in that message) and three marks: the member's own pain or injury, a
 * dispute with the coach or app, and not-English. The theme list came from a
 * read of every typed question, and is the one the admin Coach chat tab filters
 * by (src/components/admin/chatThemes.ts names them; the
 * 20261223300000 migration lists them). After the new questions, a run spends
 * any batches it has left on rows that have the old labels but no theme yet.
 *
 * Lasting requests (2026-12-24): each question also gets one more mark, set
 * when the member asks for something to hold from now on. Whether anything was
 * SAVED for it is not decided here: the admin read looks for a saved request
 * near the message (the 20261224300000 migration). Nothing a member sees
 * changes.
 *
 * Self-healing: unclassified = "no row yet", so a failed run, a skipped
 * message, or a model misfire is simply retried on the next run. Messages the
 * model doesn't return labels for are left unclassified (not defaulted).
 *
 * Modes:
 *   ?dry_run=true      classify ONE batch, return labels + message ids,
 *                      insert nothing. For eyeballing label quality. Returns
 *                      ids and labels only — no question text — so the
 *                      response carries no user content.
 *   ?max_batches=N     cap batches this invocation (1..20, default 5).
 *
 * Auth: X-Cron-Key header = RECONCILE_CRON_KEY (verify_jwt=false; pg_cron
 * sends the header). Anyone else gets 403. Responses carry counts/ids/labels,
 * never chat content.
 *
 * Deploy:   supabase functions deploy classify-chat-questions
 * Schedule: nightly via pg_cron, e.g.
 *   SELECT cron.schedule('classify-chat-questions-nightly', '15 3 * * *', $$
 *     SELECT net.http_post(
 *       url := '<project-url>/functions/v1/classify-chat-questions',
 *       headers := '{"Content-Type": "application/json"}'::jsonb,
 *       body := '{}'::jsonb
 *     );
 *   $$);
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { MODELS } from "../_shared/model-profiles.ts";
import { fetchWithTimeout } from "../_shared/fetch-with-timeout.ts";
import { requireCronKey } from "../_shared/cron-auth.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY")!;
const RECONCILE_CRON_KEY = Deno.env.get("RECONCILE_CRON_KEY");

const BATCH_SIZE = 20;
const MAX_Q_CHARS = 800;
const MAX_A_CHARS = 1200;

const TOPICS = new Set(["engine", "training", "body", "performance", "product", "other"]);
const INTENTS = new Set(["question", "feature_request", "complaint", "praise"]);
// Must match the CHECK in 20261223300000_coach_chat_themes.sql and chatThemes.ts.
export const THEMES = new Set([
  "D1", "D2", "D3", "D4", "D5", "C1", "C2", "C3", "C4", "C5", "C6", "A1", "A2", "B1", "B2",
  "L1", "L2", "P1", "P2", "K1", "K2", "G1", "G2", "O1", "O2", "O3",
]);

const SYSTEM = `You classify questions that users asked a fitness coaching AI. For each numbered item (the user's QUESTION and the coach's ANSWER), assign labels.

topic — exactly one of:
- engine: the "Year of the Engine" conditioning program — its training days, pacing targets, intervals, time trials, erg/bike/row sessions, RPMs, energy systems, aerobic/anaerobic conditioning work
- training: all other training — strength, skills, technique, programming, workout strategy, scaling, competition prep
- body: the athlete's body — nutrition, fueling, weight, supplements, injury, pain, soreness, recovery, sleep, mobility
- performance: benchmarks and standing — "how do I compare", scores, percentiles, testing, what's elite, realistic goals for a test
- product: the app or business — features, plans, pricing, billing, account, how the app works
- other: none of the above

intent — exactly one of:
- question: seeking coaching, information, or advice (the default)
- feature_request: asking for a capability the product doesn't obviously have ("can you/the app do X?")
- complaint: frustration or dissatisfaction with the product, program, or answers
- praise: positive feedback

buying_intent — true only if the user shows interest in paid plans, upgrades, or what a subscription includes.

review_worthy — true if a human should review this exchange: the answer looks wrong, evasive, or hedgy; the question is injury/pain/medical territory; or the user is clearly frustrated.

theme — exactly one code: the main thing the member wants in this message. The app sells "Year of the Engine" (conditioning on bike, rower, ski or run: day types, pacing targets, time trials) and AI-written strength, skills and metcon programs. A short reply takes the theme of what the coach's answer shows the conversation is about.
Doing today's session
- D1 pace and targets: what pace, RPE, heart rate, watts, calories or load to aim for; how to approach or pace a session or metcon
- D2 targets in my units: asks for the targets converted (km/h, min/500m, cal/hr, per mile, RPM)
- D3 what does the workout mean: how many reps or rounds, each side or total, rest, which variation, how the metcon flows, what an exercise is
- D4 why this session, what's coming: purpose of a day type, how the program is built and progresses, what next week or month holds, when the next test is
- D5 warm-up: asks for or about a warm-up
Changing the program
- C1 swap, equipment: change or remove something because they lack equipment or it is unavailable today
- C2 swap, pain: change or remove something because of pain, injury or soreness
- C3 swap or add, preference: change, remove, add or reorder for any other reason (dislike, wants more of something, short on time today, combining days)
- C4 doesn't fit me: says the program or session is too long, too short, too easy, too hard, too light, too heavy, too much or too little volume
- C5 doesn't match my goal, rebuild: the program ignores their stated goal, equipment or time overall; wants it regenerated, restructured, different days per week or a different style
- C6 one-off workout: asks the coach to write a workout or plan outside the program
After the session
- A1 review what I did: asks for feedback on a logged session, or reports results, how it felt or what they did
- A2 how do I compare, am I improving: benchmarks, percentiles, what is good or elite, expected progress, level, weakest area
Body
- B1 pain, injury, medical: describes or asks about pain, injury or a condition (when not mainly asking for a swap, which is C2)
- B2 fatigue, recovery, food: tiredness, rest days, sleep, nutrition, body weight, supplements
Fitting it into life
- L1 combining with other training: mixing with classes, lifting or sport; ordering or spacing days; whether one kind of training hurts another; missed days
- L2 which program or track: choosing between programs, versions, 3-day or 5-day, which machine to use for the program
The app
- P1 where is it, how do I: how to log, find, change settings, profile or equipment; how a feature works
- P2 something is wrong or locked: a bug, missing data, access or billing problem, wrong content shown
The coach itself
- K1 what can you see or remember: asks whether the coach can see their program, logs, profile or earlier messages, or what it can do
- K2 you're wrong: the message is mainly telling the coach its answer or number was wrong (only when no other theme fits better; dispute must be true)
General knowledge
- G1 training concepts and technique: general questions not about their own program
- G2 for my gym or athletes: a coach or gym owner asking for material for other people
Other
- O1 telling the coach about me: giving background, goals, equipment, schedule; answering the coach's questions about themselves
- O2 thanks, praise, greetings, small talk
- O3 unclear: cannot tell

pain — true if the message mentions the member's own pain, injury, soreness that limits them, or a medical condition.

dispute — true if the member says the coach or the app got something wrong, or pushes back on its answer.

not_english — true if the question is not written in English.

lasting — true if the member asks for something about their training to hold FROM NOW ON, beyond today's session: "from now on", "going forward", "always", "never", "no more", "stop giving me", "every week", "until I say", or a plain standing preference ("I don't want burpees in my program"). False for a change to today only, a question, or a fact about themselves with no request.

A question comparing Engine outputs to peers is performance, not engine. When torn between engine and training, pick engine only if it's clearly about Engine conditioning work.

Output ONLY a JSON array, no prose, no code fences:
[{"i": 1, "topic": "engine", "intent": "question", "buying_intent": false, "review_worthy": false, "theme": "D1", "pain": false, "dispute": false, "not_english": false, "lasting": false}, ...]
Include every item number you were given exactly once.`;

interface MsgRow {
  id: string;
  user_id: string;
  question: string;
  answer: string | null;
}

interface Label {
  topic: string;
  intent: string;
  buying_intent: boolean;
  review_worthy: boolean;
  theme: string;
  mentions_pain: boolean;
  disputes: boolean;
  not_english: boolean;
  /** The member asked for something to hold from now on (2026-12-24). The
   *  admin Coach chat tab lists the ones with no saved request beside them. */
  lasting_request: boolean;
}

/** Parse and validate the model's JSON array into per-item labels (1-based i). */
export function parseLabels(raw: string, count: number): Map<number, Label> {
  const out = new Map<number, Label>();
  const match = raw.match(/\[[\s\S]*\]/);
  if (!match) return out;
  try {
    const arr = JSON.parse(match[0]);
    if (!Array.isArray(arr)) return out;
    for (const item of arr) {
      const i = Number(item?.i);
      if (!Number.isInteger(i) || i < 1 || i > count || out.has(i)) continue;
      const topic = TOPICS.has(item?.topic) ? item.topic : "other";
      const intent = INTENTS.has(item?.intent) ? item.intent : "question";
      out.set(i, {
        topic,
        intent,
        buying_intent: item?.buying_intent === true,
        review_worthy: item?.review_worthy === true,
        // An unknown code is stored as "unclear" so the row is not asked about forever.
        theme: THEMES.has(item?.theme) ? item.theme : "O3",
        mentions_pain: item?.pain === true,
        disputes: item?.dispute === true,
        not_english: item?.not_english === true,
        lasting_request: item?.lasting === true,
      });
    }
  } catch { /* unparseable → empty map → batch retried next run */ }
  return out;
}

async function classifyBatch(rows: MsgRow[]): Promise<Map<number, Label>> {
  const items = rows
    .map((r, idx) => {
      const q = r.question.slice(0, MAX_Q_CHARS);
      const a = (r.answer ?? "").slice(0, MAX_A_CHARS);
      return `### ${idx + 1}\nQUESTION: ${q}\nANSWER: ${a || "(no answer recorded)"}`;
    })
    .join("\n\n");

  const resp = await fetchWithTimeout(
    "https://api.anthropic.com/v1/messages",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODELS.haiku,
        max_tokens: 100 * rows.length + 100,
        system: SYSTEM,
        messages: [{ role: "user", content: items }],
      }),
    },
    60_000,
  );
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`Claude HTTP ${resp.status}: ${body.slice(0, 200)}`);
  }
  const data = await resp.json();
  return parseLabels(data?.content?.[0]?.text ?? "", rows.length);
}

Deno.serve(async (req) => {
  // Only the scheduler may call this. It sends X-Cron-Key = RECONCILE_CRON_KEY,
  // a secret we set ourselves (not the platform service key, whose format
  // drift is why the old bearer check was dropped). Fail-closed.
  const denied = requireCronKey(req, RECONCILE_CRON_KEY);
  if (denied) return denied;
  const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  const url = new URL(req.url);
  const dryRun = url.searchParams.get("dry_run") === "true";
  const maxBatches = dryRun
    ? 1
    : Math.min(Math.max(parseInt(url.searchParams.get("max_batches") ?? "5", 10) || 5, 1), 20);

  let processed = 0;
  let inserted = 0;
  let themed = 0; // older rows given a theme this run
  let batches = 0;
  const errors: string[] = [];
  // dry-run preview: ids + labels only, never question text.
  const preview: Array<{ message_id: string } & Label> = [];

  try {
    for (let b = 0; b < maxBatches; b++) {
      // Unclassified = no insights row. The !left + is-null embed filter is
      // the PostgREST idiom for an anti-join.
      const { data: rows, error } = await supa
        .from("chat_messages")
        .select("id, user_id, question, answer, chat_question_insights!left(message_id)")
        .is("chat_question_insights", null)
        .not("question", "is", null)
        .neq("question", "")
        .order("created_at", { ascending: true })
        .limit(BATCH_SIZE);
      if (error) throw new Error(`select failed: ${error.message}`);
      const batch = (rows ?? []) as unknown as MsgRow[];
      if (batch.length === 0) break;

      batches++;
      processed += batch.length;
      const labels = await classifyBatch(batch);

      if (dryRun) {
        for (const [i, l] of labels) preview.push({ message_id: batch[i - 1].id, ...l });
        break;
      }

      const toInsert = [...labels.entries()].map(([i, l]) => ({
        message_id: batch[i - 1].id,
        user_id: batch[i - 1].user_id,
        ...l,
        model: MODELS.haiku,
      }));
      if (toInsert.length > 0) {
        const { error: insErr } = await supa
          .from("chat_question_insights")
          .upsert(toInsert, { onConflict: "message_id", ignoreDuplicates: true });
        if (insErr) throw new Error(`insert failed: ${insErr.message}`);
        inserted += toInsert.length;
      }
      // Items the model skipped stay unclassified and retry next run. If the
      // whole batch yielded nothing, stop rather than spin on the same rows.
      if (toInsert.length === 0) {
        errors.push(`batch ${batches}: model returned no usable labels`);
        break;
      }
    }
    // Batches left over go to rows labelled before themes existed: they have
    // a row but no theme. Only the theme and its marks are written; the older
    // labels stay as they were.
    for (let b = batches; b < maxBatches && !dryRun && errors.length === 0; b++) {
      // One read: messages whose labels row exists but has no theme.
      const { data: msgs, error: msgErr } = await supa
        .from("chat_messages")
        .select("id, user_id, question, answer, chat_question_insights!inner(message_id)")
        .is("chat_question_insights.theme", null)
        .order("created_at", { ascending: true })
        .limit(BATCH_SIZE);
      if (msgErr) throw new Error(`theme select failed: ${msgErr.message}`);
      const batch = ((msgs ?? []) as unknown as MsgRow[]).filter((m) => m.question);
      if (batch.length === 0) break;

      batches++;
      const labels = await classifyBatch(batch);
      if (labels.size === 0) {
        errors.push(`theme batch ${batches}: model returned no usable labels`);
        break;
      }
      for (const [i, l] of labels) {
        const { error: upErr } = await supa
          .from("chat_question_insights")
          .update({ theme: l.theme, mentions_pain: l.mentions_pain, disputes: l.disputes, not_english: l.not_english, lasting_request: l.lasting_request })
          .eq("message_id", batch[i - 1].id)
          .is("theme", null);
        if (upErr) throw new Error(`theme update failed: ${upErr.message}`);
        themed++;
      }
    }
  } catch (e) {
    errors.push((e as Error).message);
  }

  // Remaining unclassified (same anti-join, count only).
  const { count: remaining } = await supa
    .from("chat_messages")
    .select("id, chat_question_insights!left(message_id)", { count: "exact", head: true })
    .is("chat_question_insights", null)
    .not("question", "is", null)
    .neq("question", "");

  return new Response(
    JSON.stringify(
      { dry_run: dryRun, batches, processed, inserted, themed, remaining: remaining ?? null, errors, ...(dryRun ? { preview } : {}) },
      null,
      2,
    ),
    { status: errors.length > 0 ? 500 : 200, headers: { "Content-Type": "application/json" } },
  );
});
