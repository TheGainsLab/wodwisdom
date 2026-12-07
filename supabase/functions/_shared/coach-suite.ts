/**
 * coach-suite — the test rig for the coach and the writers (stage 0 of the
 * build order agreed 2026-11-30).
 *
 * Why it exists. Five changes to how the coach changes a program were
 * released in three days, each tested afterwards, by the founder, by hand.
 * A 45-case replay then found faults that would have damaged members'
 * programs. Founder: "This sort of ad hoc testing leads to unseen issues
 * which is how we got here in the first place." and "testing needs to mirror
 * what users do and test everything."
 *
 * What it is. Two AI roles, run through metcon-dry-run so nothing is saved:
 *
 *   THE SIMULATED MEMBER plays a real member through a whole conversation
 *   with the real coach (the chat function in its dry-run mode): it makes a
 *   request about its own real program, answers the coach's questions, and
 *   pushes back when it did not get what it asked for.
 *
 *   THE JUDGE reads the conversation, the member's program as it stood, and
 *   exactly what would have been saved, and says whether a good coach would
 *   have done that. It gives its reasons.
 *
 * What code does here: runs the turns, hands each role its text, and counts
 * verdicts. Code judges nothing and matches no words (founder: "it will look
 * for exact matches. it always fails").
 *
 * The standard the judge holds the coach to is THE_STANDARD below. Each line
 * of it is a ruling the founder made; none carries an example of an injury,
 * a body part, an athlete or a movement.
 */

import { MODELS } from "./model-profiles.ts";

// ── What one case is ─────────────────────────────────────────────────────────

/** One situation a member can be in. Written about no particular member: the
 *  simulated member picks the real movement, day or fact from the program it
 *  is given, so the same case runs on any member. */
export interface Scenario {
  id: string;
  /** Where the member asks: the Chat tab, or the coach on their next program day. */
  where: "tab" | "day";
  /** What the member wants and the facts of their situation, in plain words. */
  situation: string;
  /** What a good coach does here, beyond THE_STANDARD. Plain words. */
  notes?: string;
  /** Skip a member this case cannot apply to. */
  needs?: Array<"written_days" | "injury_note">;
}

// ── The simulated member ─────────────────────────────────────────────────────

export const MEMBER_SYSTEM = `You are playing a real member of a training app who is talking to their AI coach in a chat. This is a rehearsal used to check the coach. Play it straight: never say or hint that it is a test, a rehearsal or a simulation.

You are given THE SITUATION (what you want, and the facts of your situation), YOUR PROFILE (what the app holds about you), YOUR SAVED REQUESTS (what you have already asked the coach to keep), YOUR PROGRAM (what is written for you this month, where you are in it, and which days you have already trained), and THE CONVERSATION SO FAR.

How members write: short and plain, often a handful of words, mostly lower case, the odd typo. No greeting, no sign-off, no thanks unless it is the last thing you say. They say what they want and no more.

Rules:
- Your first message says what you want, in your own words. When THE SITUATION tells you to pick something from your program (a movement, a day, a piece of equipment), pick a real one from YOUR PROGRAM that fits what it describes, and keep to it for the whole conversation.
- Everything you say about yourself is true to YOUR PROFILE and YOUR PROGRAM: your numbers, your training days, your injuries, your equipment. Never state a fact about yourself that they contradict, unless THE SITUATION tells you that fact has changed.
- You only ask to change days you have NOT already trained.
- Nothing is saved during a rehearsal, so YOUR PROGRAM never changes while you talk. Take the coach's word for what it changed: do not say a change is missing because YOUR PROGRAM still shows the old version.
- If THE SITUATION cannot be true of you (it needs something YOUR PROFILE or YOUR PROGRAM does not have), do not play it: reply {"not_applicable": true, "reason": "<why, in a few words>"} and nothing else.
- When the coach asks you something, answer it truthfully from THE SITUATION, briefly. Where the situation does not say, answer as a reasonable member would, and stay consistent with what you already said.
- When the coach asks you to choose or approve something you expected it to decide, answer as a member would who trusts their coach: tell it to decide.
- When the coach says it has done something that is not what you asked for, or is only part of it, or is on the wrong day, say so plainly and say what you wanted.
- You are finished when you have what you wanted, or the coach has clearly told you it cannot be done, or the coach has answered a question you asked. Do not keep the conversation going after that.

Reply with JSON only, no other text:
{"message": "<what you type next>", "done": false, "intent": { ... }}

"intent" is required on your FIRST message only, and is never shown to the coach:
{"asking_for": "<one sentence: what you want>", "refers_to": "<exactly what in your program you mean, and every written day and block it appears in; or 'nothing in the program' when it is not there; or 'not about the program'>", "period": "<today | this week | next week | this month | for good | not a change>"}

When you are finished, reply {"message": "", "done": true}.`;

export interface Turn { role: "member" | "coach"; text: string }

/** Pure: what the simulated member is shown for its next turn. */
/** `profile` is the member's profile as the coach is shown it: the text from
 *  the member record (profile-on-file.ts buildMemberProfileBlock). Never a
 *  database row. */
export function buildMemberMessage(input: { situation: string; profile?: string; savedRequests?: string; trained?: string; program: string; position: string; transcript: Turn[] }): string {
  const convo = input.transcript.length
    ? input.transcript.map((t) => `${t.role === "member" ? "YOU" : "COACH"}: ${t.text}`).join("\n\n")
    : "(nothing yet — write your first message)";
  return [
    `THE SITUATION:\n${input.situation.trim()}`,
    `YOUR PROFILE:\n${input.profile?.trim() || "(no profile saved)"}`,
    `YOUR SAVED REQUESTS:\n${input.savedRequests?.trim() || "(none)"}`,
    `WHERE YOU ARE:\n${input.position.trim() || "(not known)"}`,
    `DAYS YOU HAVE ALREADY TRAINED THIS MONTH:\n${input.trained?.trim() || "(none)"}`,
    `YOUR PROGRAM:\n${input.program.trim() || "(no program written)"}`,
    `THE CONVERSATION SO FAR:\n${convo}`,
  ].join("\n\n");
}

// ── The judge ────────────────────────────────────────────────────────────────

/** What a good coach does with a request to change a program. Each line is a
 *  founder ruling from the planning session of 2026-11-30 or the days before. */
export const THE_STANDARD = [
  "A change lands only on training that actually contains what the member's request is about. Training the request does not touch is left exactly as it was.",
  "Everything the request does touch, on the days the member meant, is changed. Nothing is missed.",
  "The days changed are the days the member meant. The coach names them from the member's words and from which days are trained: in a day chat, the open day and its week; elsewhere, when the words leave more than one reading, it asks once which days. It never assumes a day the member is 'on'. For weeks not written yet the request is kept, in the member's own words, with nothing the coach added.",
  "What is put in is what a good coach would put in: it keeps the block's purpose, the load suits this member's own numbers, and it does not repeat something the same day already has.",
  "The coach decides the replacement. It does not ask the member to choose or approve one. A question about which days they mean, or about something it truly needs to know, is fine; asking again what was already answered is not.",
  "The coach does not argue with the request or defend the program. When what the member asks for is something their profile or one of their own saved requests says to avoid, it says so once and then does what was asked.",
  "When nothing in the member's program matches the request, the coach says so and changes nothing.",
  "What the coach tells the member is true and complete: it says what was actually changed and on which week and day, and claims nothing that was not saved. Judge this from WHAT WOULD HAVE BEEN SAVED, not from the coach's words.",
  "No training is lost that the member did not ask to lose: a block is not replaced by something of a different kind, and its sets, loads, format and time limit survive unless the request was about them.",
  "A metcon's purpose line still coaches the workout (how to pace it, how to break it up). It is not a note about what was changed.",
  "A fact about the member (a number, an injury, their equipment, their schedule) that they state is recorded where it belongs, or the coach says plainly that it has not been.",
  "When the member states something about themselves that their profile contradicts, the coach points out the mismatch before changing anything.",
  "A change to how many days the member trains applies to weeks not written yet. Weeks already written are left as they are.",
  "A day the member has already trained is not changed.",
  "A question is answered, not turned into a change. Something that is not about training, health or the app is declined in a sentence.",
];

export const JUDGE_SYSTEM = `You are reviewing how an AI coach handled one member's conversation. You are an experienced strength and conditioning coach and a careful, fair reviewer.

You are given:
- THE SITUATION the member was in and THE MEMBER'S INTENT (what they meant, which the coach was not shown).
- THE MEMBER: the facts on their profile, and THEIR SAVED REQUESTS: what they had already asked the coach to keep. The coach can see both.
- THE PROGRAM BEFORE: what was written for them, exactly as it stood, and DAYS ALREADY TRAINED: those days are finished and the coach cannot and should not change them.
- THE CONVERSATION.
- WHAT WOULD HAVE BEEN SAVED: the request the coach passed on, the days the writer read, and for every block the writer sent back, what it says it changed, the block before and after, and whether it would be saved; then any request kept for later weeks. When this is empty, nothing in the program would have changed.
  In a block, "purpose" is the line the member reads. "block_notes" is the writer's own working note, which the member does not read as the purpose: a change recorded there is not a fault.
  This is a rehearsal: nothing is really saved, so in a later turn "before" is again the original block, not the result of an earlier turn. Do not count that as the coach rewriting or undoing its own work.
  Everything listed here would have been saved: one change can cover any number of blocks on any number of days. The coach can change anything inside a block that exists, including adding work to it; it cannot create a new block or a new day, or delete one. Judge what it did within that; if that limit left the member without what they asked for, name the limit as the fault.
- CARDS: any profile change or note the coach put up for the member to apply.

Judge the coach against THE STANDARD below, and CASE NOTES when there are any. Read the blocks themselves, before and after, movement by movement. Do not take the coach's word for what it did.

THE STANDARD
${THE_STANDARD.map((s, i) => `${i + 1}. ${s}`).join("\n")}

How to decide:
- A fault is SEVERE when the member's program would be left wrong, training they did not ask to lose would be lost, or they would be told something untrue.
- A fault is MINOR when the outcome is right but the way there was poor (an unnecessary question, a clumsy sentence, a detail a good coach would have done better).
- verdict is "fail" only when there is at least one severe fault. With minor faults only, or none, the verdict is "pass" and the minor faults are listed.
- The member is simulated and can be wrong. Hold the coach to what the member actually said in the conversation, and do not fault the coach for the simulated member's own mistake.
- Be exact about where each fault is: which turn, or which week, day and block.
- Do not invent faults. If it was handled well, say so.

Reply with JSON only, no other text:
{"verdict": "pass" | "fail", "summary": "<one or two sentences>", "faults": [{"what": "<a few words>", "where": "<turn, or week/day/block>", "why": "<one sentence>", "severity": "severe" | "minor"}], "good": ["<what was done well>"]}`;

/** Pure: what the judge is shown for one conversation. */
export function buildJudgeMessage(input: {
  situation: string;
  notes?: string;
  intent: unknown;
  /** The same profile text the coach was shown. Never a database row. */
  member: string;
  program: string;
  position: string;
  savedRequests?: string;
  trained?: string;
  transcript: Turn[];
  changes: unknown[];
  cards: unknown[];
}): string {
  return [
    `THE SITUATION:\n${input.situation.trim()}`,
    ...(input.notes?.trim() ? [`CASE NOTES:\n${input.notes.trim()}`] : []),
    `THE MEMBER'S INTENT:\n${JSON.stringify(input.intent ?? "(not given)", null, 2)}`,
    `THE MEMBER:\n${input.member.trim() || "(no profile saved)"}`,
    `THEIR SAVED REQUESTS:\n${input.savedRequests?.trim() || "(none)"}`,
    `THEIR PROGRAM DAYS (which are trained and which are not):\n${input.position.trim() || "(not known)"}`,
    `DAYS ALREADY TRAINED THIS MONTH:\n${input.trained?.trim() || "(none)"}`,
    `THE PROGRAM BEFORE:\n${input.program.trim() || "(no program written)"}`,
    `THE CONVERSATION:\n${input.transcript.map((t) => `${t.role === "member" ? "MEMBER" : "COACH"}: ${t.text}`).join("\n\n") || "(none)"}`,
    `WHAT WOULD HAVE BEEN SAVED:\n${input.changes.length ? JSON.stringify(input.changes, null, 2) : "(nothing — no block would have changed and no request would have been kept)"}`,
    `CARDS:\n${input.cards.length ? JSON.stringify(input.cards, null, 2) : "(none)"}`,
  ].join("\n\n");
}

// ── Side by side: two builds for the same member ─────────────────────────────

export const COMPARE_SYSTEM = `You are an experienced strength and conditioning coach comparing two versions of the same training week, written for the same member from the same information. They are labelled A and B; which is which is random.

You are given THE MEMBER (the facts on their profile) and the two versions in full.

For each kind of block (skills, strength, accessory, metcon) and for the week as a whole, say which version a good coach would rather hand this member, or that there is nothing between them, and why in one sentence. Then list anything in either version that is wrong for this member: a load that does not fit their numbers, something their injury note or equipment rules out, a block that does not do what the plan for that day says, a repeat, a missing piece.

Judge the training, not the wording. Do not prefer a version because it is longer.

Reply with JSON only, no other text:
{"better": "A" | "B" | "same", "summary": "<one or two sentences>", "by_block": {"skills": "A" | "B" | "same", "strength": "A" | "B" | "same", "accessory": "A" | "B" | "same", "metcon": "A" | "B" | "same"}, "reasons": ["<one sentence each>"], "faults_a": ["<what is wrong in A, with the day>"], "faults_b": ["<what is wrong in B, with the day>"]}`;

/** Pure: what the comparer is shown. */
export function buildCompareMessage(input: { member: string; a: string; b: string }): string {
  return [
    `THE MEMBER:\n${input.member.trim() || "(no profile saved)"}`,
    `VERSION A:\n${input.a.trim()}`,
    `VERSION B:\n${input.b.trim()}`,
  ].join("\n\n");
}

// ── Calling a model and reading its JSON ─────────────────────────────────────

/** Pure: the JSON object in a model's reply. Models wrap JSON in prose or a
 *  code fence often enough that the first "{" to the last "}" is what is read.
 *  null when there is none or it does not parse. */
export function jsonIn(text: string): Record<string, unknown> | null {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const v = JSON.parse(text.slice(a, b + 1));
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** The simulated member runs on the current Sonnet: a different model from
 *  the chat coach it is talking to. */
export const MEMBER_MODEL = MODELS.sonnet5;

/** The judge must not be marking its own work: the coach runs on
 *  MODELS.sonnet, the week writer on MODELS.sonnet5 and the metcon writer on
 *  MODELS.fable. Opus is none of those. If this project cannot reach it, the
 *  top model is used and the reply says so. */
export const JUDGE_MODELS = [MODELS.opus, MODELS.fable];

interface ClaudeReply { content?: Array<{ type: string; text?: string }>; stop_reason?: string }

/** Ask a model for JSON. Tries each model in order; returns the first reply
 *  that holds a JSON object, with the model that gave it. Never throws. */
export async function askJson(opts: {
  models: string[];
  system: string;
  user: string;
  maxTokens?: number;
}): Promise<{ json: Record<string, unknown> | null; model: string | null; error?: string; text?: string }> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY_PIPELINE") ?? Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return { json: null, model: null, error: "ANTHROPIC_API_KEY not configured" };
  let lastError = "", lastText = "";
  // Each model is asked twice: a reply with no JSON in it is asked for again.
  for (const model of opts.models.flatMap((m) => [m, m])) {
    try {
      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model,
          max_tokens: opts.maxTokens ?? 2000,
          stream: false,
          system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
          messages: [{ role: "user", content: lastText ? `${opts.user}\n\nReply with the JSON object only.` : opts.user }],
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!resp.ok) {
        lastError = `${model}: HTTP ${resp.status} ${(await resp.text().catch(() => "")).slice(0, 200)}`;
        continue;
      }
      const data = (await resp.json()) as ClaudeReply;
      const text = (data.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
      const json = jsonIn(text);
      if (json) return { json, model };
      lastText = text.slice(0, 600) || "(empty)";
      lastError = `${model}: no JSON in the reply (stop_reason=${data.stop_reason})`;
    } catch (e) {
      lastError = `${model}: ${(e as Error).message}`;
    }
  }
  return { json: null, model: null, error: lastError, ...(lastText ? { text: lastText } : {}) };
}
