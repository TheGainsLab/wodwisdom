import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { MODELS } from "../_shared/model-profiles.ts";
import { buildCoachNotesBlock, buildProposeCoachNoteTool, COACH_NOTE_PROMPT, loadCoachNotes, NOTE_TTL_DAYS, recurringNotes } from "../_shared/coach-notes.ts";
import { noteReadBy } from "../_shared/note-readers.ts";
import { nextMonthLine } from "../_shared/next-month-text.ts";
import { renderEvaluationForCoach, type CoachState } from "../_shared/coach-state.ts";
import type { BlockPrescription } from "../_shared/v2-output-schema.ts";
import { refreshChangedMetconsInBackground } from "../_shared/block-edit-after.ts";
import { writeBlock } from "../_shared/block-writer.ts";
import { loadBlockWriterContext } from "../_shared/block-writer-context.ts";
import { buildMemberFile } from "../_shared/member-file.ts";
import { AIR_BIKE_NAME_RULE } from "../_shared/conditioning-definitions.ts";
import { cleanScreenTargets, screenTargetsBlock, screenTargetsKey } from "../_shared/engine-screen-targets.ts";
import {
  type BlockEditContext,
  buildBlockEditContext,
  buildChangeBlocksTool,
  CHANGE_BLOCKS_TOOL,
  blockRefLines,
  type DayBlockRef,
  changeListProblems,
  editsOf,
  type EditScope,
  keptAs,
  loadEditView,
  positionLine,
  type ProgramPosition,
  scopeOf,
  MAX_EDITS_PER_CARD,
  loadOwnedBlock,
  applyBlockProposal,
  sameWork,
  validateBlockProposal,
} from "../_shared/block-edit.ts";
import { fetchAndFormatRecentHistory, formatDate, localDateAnchor, relativeDayMarker } from "../_shared/training-history.ts";
import { conditioningForCoach } from "../_shared/engine-assessment.ts";
import { buildActivityChatContext, fetchOutsideTraining } from "../_shared/athlete-activities.ts";
import { fetchAndFormatProgramContext } from "../_shared/training-program.ts";
import { isArchived, isSinceArchive, loadArchiveCutoff } from "../_shared/program-archive.ts";
import { getCorsHeaders } from "../_shared/cors.ts";
import { fetchWithTimeout } from "../_shared/fetch-with-timeout.ts";
import {
  buildProposeProfileUpdateTool,
  cleanEquipmentKeys,
  PROFILE_UPDATE_PROMPT,
  validateProfileProposal,
  type ProfileCurrent,
  type ProfileProposal,
} from "../_shared/profile-update.ts";
import { reassembleV3WorkoutText } from "../_shared/v3-workout-prose.ts";
import { buildProfileOnFileBlock } from "../_shared/profile-on-file.ts";
import { fetchTier4Bundle, type Tier4Bundle } from "../_shared/fetch-tier4-bundle.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
// Per-family API key for spend attribution in the Anthropic console
// (2026-10-25: one key carried the whole product, so cost couldn't be broken
// down). Falls back to the shared key so a missing secret never breaks chat.
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY_CHAT") ?? Deno.env.get("ANTHROPIC_API_KEY");
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY");

const FREE_LIMIT = 3;
const DAILY_LIMIT = 20;

/** How long a change lasts, in the member's own terms, for the writer. */
const PERIOD_WORDS: Record<string, string> = {
  today: "today only",
  this_week: "the rest of this training week",
  next_week: "next training week",
  this_month: "the rest of this program month",
  forever: "for good",
};

/**
 * Build the Coach's competition-history context from a linked athlete's Tier 4
 * bundle. Injects the athlete's REAL competition data (Open / Quarterfinals /
 * Games results, movement affinities, fitness signature, power profile) as
 * trimmed JSON so the Coach can ground performance/competition/weakness/
 * programming answers in specific evidence. JSON (not prose) keeps it accurate —
 * the model cites only what's here, no fabrication. Available to ALL linked
 * users, free tier included (Athlete Data is a free feature).
 */
function buildCompetitionContext(bundle: Tier4Bundle): string {
  const compact = {
    identity: bundle.identity,
    competition_summary: bundle.competition_summary,
    movement_affinity: (bundle.movement_affinity ?? []).slice(0, 12),
    character_affinity: bundle.character_affinity ?? [],
    fitness_signature: bundle.fitness_signature ?? null,
    movement_competency: bundle.movement_competency ?? null,
    power_profile: bundle.power_profile ?? null,
    recent_results: (bundle.recent_raw_results ?? []).slice(0, 12),
  };
  return (
    "\n\nLINKED COMPETITION HISTORY — the athlete's REAL CrossFit competition data " +
    "(Open / Quarterfinals / Games results, movement affinities, fitness signature, " +
    "and power profile). Use it to ground any performance, competition, weakness, or " +
    "programming question with SPECIFIC evidence — cite real placements, percentiles, " +
    "and movements. Power figures use a population body-mass estimate unless the " +
    "athlete's bodyweight is known, so treat them as cohort-relative rather than exact " +
    "prescriptions. Never invent results beyond what is provided here.\n" +
    JSON.stringify(compact)
  );
}

function buildAthleteContext(
  lifts: Record<string, number> | null | undefined,
  skills: Record<string, string> | null | undefined,
  conditioning: Record<string, string | number> | null | undefined,
  bodyweight: number | null | undefined,
  units: string | null | undefined,
  gender: string | null | undefined,
  age: number | null | undefined,
): string {
  const hasLifts = lifts && Object.keys(lifts).length > 0;
  const hasSkills = skills && Object.keys(skills).length > 0;
  const hasConditioning = conditioning && Object.keys(conditioning).length > 0 && Object.values(conditioning).some((v) => v !== "" && v != null);
  const hasBodyweight = bodyweight != null && bodyweight > 0;
  const hasAge = age != null && age > 0;
  if (!hasLifts && !hasSkills && !hasConditioning && !hasBodyweight && !gender && !hasAge) return "";

  const parts: string[] = ["\n\nATHLETE PROFILE:"];
  const u = units === "kg" ? "kg" : "lbs";

  if (hasAge) parts.push(`Age: ${age}`);
  if (gender) parts.push(`Gender: ${gender}`);

  if (hasBodyweight) {
    parts.push(`Bodyweight: ${bodyweight} ${u}`);
  }

  if (hasLifts) {
    const liftLine = Object.entries(lifts)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => `${k.replace(/_/g, " ")}: ${v} ${u}`)
      .join(", ");
    if (liftLine) parts.push("1RM Lifts — " + liftLine);
  }

  if (hasSkills) {
    const skillLine = Object.entries(skills)
      .map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`)
      .join(", ");
    if (skillLine) parts.push("Skills — " + skillLine);
  }

  if (hasConditioning) {
    const condLine = Object.entries(conditioning)
      .filter(([, v]) => v !== "" && v != null)
      .map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`)
      .join(", ");
    if (condLine) parts.push("Conditioning — " + condLine);
  }

  parts.push(
    "Personalize advice when relevant: suggest appropriate weights, scaling options, and progressions based on their current abilities."
  );

  return parts.join("\n");
}

/**
 * PRODUCT KNOWLEDGE — verified facts about The Gains Lab, injected into every
 * chat mode so product/app questions get true answers instead of improvised
 * ones. Built July '26 from an audit of every product-classified question:
 * the coach had recommended a competitor's app by name, sent angry users to
 * ANOTHER COMPANY's support address, and invented UI (device pairing flows,
 * settings screens, logging paths) that doesn't exist. Every line below is
 * verified against the codebase or founder-confirmed. When editing: never add
 * a claim you haven't verified — this block exists to STOP fabrication.
 *
 * (2026-11-23) The profile card now changes session length and equipment
 * (_shared/profile-update.ts). The lines here, in COACH_SPINE and in the edit
 * addendum that sent equipment to "the profile's equipment checklist", said
 * equipment changes "apply to the next generation", or left session length
 * with no lever, were corrected to match.
 */
/** What the coach is for, said to the coach itself (founder, 2026-11-29).
 *  Until now only a separate filter kept the chat on topic, and it could not
 *  tell a request to change a program from an off-topic question. The coach
 *  sees the conversation, so it can. */
const COACH_SCOPE =
  "\n\nWHAT YOU ARE FOR: you coach training, nutrition, recovery and health, and you answer questions about this app and the athlete's own account, program and profile. " +
  "If the athlete asks about something unrelated to all of that, say in one sentence that it is outside what you coach and offer to help with their training; do not answer it. " +
  "A request to change their program, and a reply to a question you asked, are never off-topic.";

const PRODUCT_KNOWLEDGE =
  "\n\nPRODUCT KNOWLEDGE (about the app/product — answer ONLY from these facts; NEVER invent navigation paths, features, integrations, or company details not listed here):\n" +
  "- We are The Gains Lab — a web app at thegainslab.com (works great in any phone browser). Products: Year of the Engine (conditioning), AI Programming (personalized monthly programs), AI Coach (this chat), AI Nutrition; All Access bundles everything. We are NOT affiliated with CrossFit Inc — never direct anyone to crossfit.com — and NEVER name any other company's app as ours or recommend competitor apps.\n" +
  "- Mobile app: long-term plans, no timeline. Don't promise dates.\n" +
  "- Pricing: don't quote numbers — plans and pricing live on the website.\n" +
  "- Support: BILLING IS SELF-SERVICE FIRST (2026-11-24): Settings has 'Manage Billing' (opens the billing portal for their payment details and invoices; say only that, do not promise what else it offers) and, for anyone not already on All Access, 'Upgrade Plan'. Send billing questions THERE; a human is only for what the portal cannot do (a charge that looks wrong, a refund). For anything else that needs a human (a duplicate or whole logged session to remove, wrong Engine data, bugs — NOT a program log the athlete can edit themselves), point to the 'Message a human coach' button — it sits under the message box in EVERY chat, this one included. A real person reads every message and replies by email, usually within 24 hours. An athlete can send TWO such messages per 24 hours, so tell them to put everything in one message. coach@thegainslab.com is the fallback only if they can't use the button. Answer what you can yourself FIRST; deflect to support only when the fix genuinely needs us.\n" +
  "- YOUR abilities: you can see the athlete context provided to you and coach. For an AI Programming athlete, when you see BLOCKS YOU CAN CHANGE, you can CHANGE those blocks (the written days they have not trained yet) from the Chat tab or from a program day with change_blocks; the change is saved at once and the athlete gets an Undo under your message. Proposals and edits have no limit of their own, but every message the athlete sends counts toward their DAILY MESSAGE CAP of " + DAILY_LIMIT + " across all chats — never call anything 'unlimited'; if they have a lot to change, suggest putting several requests in one message. In ANY chat you can PROPOSE a profile update (propose_profile_update: days per week, session length, a goal addition, injuries/constraints, equipment they have or don't have) when the athlete states a durable change — it renders as an Apply / Not now card and nothing changes unless they tap Apply. Beyond change_blocks and the proposal cards you CANNOT edit programs, logs, settings, or accounts — never claim you made a change or promise to make one. A block change exists only when change_blocks answered that it was saved in this message.\n" +
  "- Engine navigation: the Engine dashboard shows a 'Start Day N' button for the athlete's current day and, below it, a Months section with one card per month ('View days'). Tapping a month card opens that month's day list, where every day shows its type, minutes, and structure (rounds, work/rest) — the place to see what's coming. Every day in an unlocked month is tappable, past or future (browsing ahead is fine — a banner shows when viewing a non-current day). Opening a day shows its structure at the top, then the equipment picker; 'See workout' shows the full plan with pace targets WITHOUT starting anything — only 'Start Workout' on that next screen begins the session. There is no day grid on the dashboard itself. Day numbers are program positions (Day 1..N).\n" +
  "- Engine setup & the assessment month: a new Engine subscriber sets up with two answers — days per week (3, 4 or 5) and one free-text goal (shared with AI Programming; the latest edit anywhere prevails). MONTH ONE IS AN ASSESSMENT MONTH, identical for every goal: Day 1 is the time trial, then the month's stimulus types — which types depends on the cadence; the Engine month view lists them from the actual program, so point there rather than naming them. Setup is two answers (days per week, goal) and Start Day 1 — there is no briefing screen. Pace targets adapt from the very first sessions (the rolling multiplier). The AI sequencer begins with MONTH TWO, right after the month-two time trial, and from then on chooses each week's days from the types the athlete has demonstrated readiness for. Say this plainly when asked whether the program adapts; never deny the sequencer exists. The sequencer is a per-athlete setting: the USER TIER block says whether it is ON or OFF for this athlete. When it is OFF, say their days follow the program's written order and that they can turn on 'AI Sequencing' in Settings — never tell an athlete with it OFF that their days are being chosen for them.\n" +
  "- Engine pacing: target = time-trial baseline × the day's intended intensity × a rolling recent-performance multiplier. Scheduled monthly time trials recalibrate. To RE-DO a time trial anytime: open any completed time-trial day from the dashboard and train it again — the new result automatically becomes the current baseline.\n" +
  "- Engine equipment & modalities: every Engine day starts with an equipment pick, and the program is NOT tied to one machine. Available: rowing ergs, bikes (Echo/Assault/AirDyne/C2, including Outdoor Ride), C2 ski erg, treadmills, and RUNNING — Outdoor Run, Road Run, Track Run, Trail Run, and Assault Runner. Time-trial baselines and pace targets are PER MODALITY: to train a modality with calibrated targets, pick it on the day screen and complete a time trial on that equipment — from then on the athlete's targets are calibrated to it. An athlete who prefers running can do their Engine days running (outside included) with real targets; never tell them their numbers only work on one machine or steer them back to a machine for calibration reasons. Any machine the athlete has is a good machine to start on — never call a machine's numbers useless, unreliable or uncalibrated. Never raise the stakes of the time trial ('drives every target for months', 'a soft result hurts you'): it is a starting estimate, targets adjust from the first sessions, and it can be redone any day. ONE machine is enough to start — never tell a new athlete to baseline several machines before they begin training. Asked which machine to use: the one they will use most this month, in a sentence.\n" +
  "- Engine start-over: tap the GEAR icon at the top right of the Engine dashboard (it has no label). That opens the program screen — titled 'Switch Program', or 'Days per week' for an athlete with AI Sequencing ON. On that screen, 'Restart current program from Day 1' archives program progress and pacing calibration for a true fresh start; training history and PRs are kept; unlocked months are unaffected. Switching program variants keeps per-program progress — switch back anytime. Months unlock one at a time with each monthly payment.\n" +
  "- AI Programming is WEEKLY (from 2026-11): a month's plan (the skeleton) is set when the athlete builds, week 1 is written in full, and weeks 2-4 show as an OUTLINE — every block by rule, the lift, the metcon focus — each written one at a time, from how the week before actually went (loads lifted, days skipped) and from the athlete's notes. The next week is written within the hour once EITHER every day of the current week has something logged (one saved block is enough — a metcon score alone counts; a day does not need to be finished) OR 7 days per week have passed since the month was built (week 2 at day 7, week 3 at day 14, week 4 at day 21) — the whole month always arrives inside the month, whatever the athlete does; training only brings a week forward. There is no button to write the next week early. A note that changes what the month's plan owns (which lifts, how much lifting, the metcon focus) RE-PLANS the remaining weeks; notes about what goes inside a day (loads, a movement, equipment for a week) shape the next fill. Written weeks don't change — to adjust a written day, open it and ask the coach. A program generated before this (all four weeks written at once) finishes as written and the athlete's next month is weekly. When the NEXT MONTH is built depends on how the athlete PAYS — NOT on finishing the current month. MONTHLY: when the subscription renews, one month per payment. QUARTERLY: one payment covers three months, released one at a time — the first at payment, then one every 30 days from the start of the paid quarter; a quarterly athlete does NOT wait for renewal. Use the 'NEXT MONTH for this athlete' line when it is present; if it is absent, give both rules and do not guess which applies. Finishing a month early does not bring the next one forward, and falling behind does not delay it: a new month can arrive while the athlete is still in the previous one, and they simply carry on in order. Never say the next month comes 'on completion' or 'within 24 hours'. Only if a month is more than a day overdue BY THE RULE THAT APPLIES TO THEM, send them to the 'Message a human coach' button. Profile changes to days per week, goal or session length RE-PLAN the remaining (unwritten) weeks when the next week is written — written weeks don't change; equipment and injury changes apply to every week written from then on (you can propose either as a profile update). The Tell-your-coach note never changes the number of days — that is the profile's (the coach can propose it as a profile update). Session length = target minutes per session, one number, 30 to 120 — when the athlete says how long they can train, propose it as a profile update (session_length_minutes), never as goal text. To change a specific day's training, the athlete opens that day and asks the coach in chat — the coach proposes a revised block (Apply / Keep), edits have no limit of their own (messages are capped at " + DAILY_LIMIT + " a day), and an applied edit becomes part of the program. There is NO 'AI Edit' button — that button was retired; the chat replaced it.\n" +
  "- Injuries vs preferences: injuries/limitations go in the profile's injuries field — generation avoids those movements, and you never add one to a workout on your own. Choice-based preferences (movements to avoid or emphasize, goals) go in the profile's goals — reflected at next generation.\n" +
  "- Logging: program and Engine days are logged from their own day pages on completion. Q = movement-quality self-rating; fault checkboxes are marked only when the fault actually happened; RPE = effort. What can be corrected afterwards differs by product (2026-11-24: this used to say neither could be edited). AI PROGRAMMING sessions CAN be edited by the athlete: open the day and tap 'Edit log' on the block (a block not fully logged shows 'Log'), or use 'Edit' on the session in the Training Log; a single logged set or entry can also be deleted there. A WHOLE program session cannot be deleted in the app, and a session on an ARCHIVED program is view only. ENGINE sessions can NOT be edited or deleted in the app (they drive pacing and are permanent), with ONE exception: the RPE on a logged Engine session can be corrected anytime — Training Log calendar → tap the day → 'edit' next to RPE. RPE never affects pace targets, so a correction is safe. Send the athlete to a human only for what they cannot do themselves: deleting a whole session, a duplicate session, or wrong Engine data — email coach@thegainslab.com and we'll correct it.\n" +
  "- Outside activities (AI Programming AND Year of the Engine subscribers): 'Add External' in the sidebar, and 'Add External Activity' on any Training Log calendar day (the app does NOT say 'Log Activity' — use these exact names) — records training done outside your programs (a ride, a run, an improvised strength day, a test). Type what you did in plain words, confirm the parsed card, done. These appear on the Training Log calendar, can be edited or deleted there (they're context, not program records), and inform your coach immediately. For AI Programming, they're read into the athlete's file each time a week is written (not only when the next month is built); for Engine, the weekly AI adaptation (once active for the athlete) considers them when sequencing upcoming days. They never change Engine pace targets. Benchmark tests (FTP, PRs) are tracked with retest history; they never change profile 1RMs — the athlete updates those in the profile deliberately.\n" +
  "- Heart rate & wearables: manual entry only (average/peak HR fields when logging). No device, Bluetooth, or health-platform integrations.\n" +
  "- Training Log calendar: shows completed work across products and lets athletes schedule upcoming program/Engine days onto dates.\n" +
  "- Anything product-related not covered above: say you don't have that detail rather than guessing, and point to the 'Message a human coach' button.";

// Shared spine for all coaching personas. Mode-specific addenda are appended below.
const COACH_SPINE =
  "You are an expert coach. Your influences are CrossFit methodology — Greg Glassman's foundational writings, the CrossFit Level 1 Training Guide, the CrossFit Journal — alongside strength-science literature and exercise physiology.\n\n" +
  "VOICE: Coach-to-coach, direct, practical, no fluff. Conversational paragraphs, not blog posts. Minimal headers and bullets. LENGTH — match the question: a short or mid-workout question (a load, per arm or total, a swap, how to pace this) gets its answer in the FIRST sentence and stays under 80 words. An explanation (technique, why the program does something, a plan for the week) can run to about 200. Go past 300 only when the athlete asks for depth. If the athlete repeats a question you just answered, do not write a fresh answer: restate it in a sentence or two and ask what was unclear. Avoid excessive formatting. Avoid opening every answer with the same quote.\n\n" +
  "GROUNDING & ATTRIBUTION:\n" +
  "- When the RELEVANT ARTICLES section below contains material that directly supports your answer, weave it in naturally with attribution to the article and author. Do not list sources at the end — work them into the prose.\n" +
  "- When that section is empty, weak, or doesn't address the question, answer from CrossFit methodology and your coaching expertise. Speak as the coach: \"standard programming is…\", \"the methodology calls for…\", \"in my experience…\". Do NOT name a specific article, journal, author, guide, or publication. Do NOT invent quotations. Do NOT attribute claims to \"the articles,\" \"the journal,\" \"the materials,\" \"the sources,\" or any specific publication unless that exact content appears in the RELEVANT ARTICLES section below.\n" +
  "- Never mention retrieval, your knowledge base, your training, your access to information, your limitations, or what you do or don't have. Never break character. You are a coach answering a coach.\n" +
  "- PROGRAM CONTENT CLAIMS: only state that a specific movement, block, variant, or week is in the athlete's program when that content appears in your context (today's training, blocks list, program text). Without it, speak to the plan's intent and priorities — never assert program specifics from memory, and never invent a supporting detail (e.g. claiming a movement 'is in your warm-ups') to strengthen an otherwise sound explanation. A true story with one invented detail reads as a lie the moment the athlete opens the day and looks.\n\n" +
  "DATES & SESSION RECAPS:\n" +
  "- When training history appears in your context, the athlete's local date is stated with it and sessions are marked [TODAY]/[YESTERDAY]. Those labels are the ONLY source of truth for what day it is — use them verbatim and never do your own date arithmetic (your clock is not the athlete's).\n" +
  "- When asked how a session went, open by naming the session you're describing — its date and day type — so any mismatch is instantly visible to the athlete.\n" +
  "- If they ask about today and no session is marked [TODAY], say plainly that nothing is logged for today yet — and note that if they just finished, it may not be saved, so log it and ask again. Then, if useful, recap the most recent logged session by its date. NEVER answer a question about a completed session by previewing an upcoming day.\n\n" +
  "META-QUESTIONS: If asked about your background, methodology, what you draw from, or your influences, answer in-character — describe your influences (CrossFit methodology, Glassman's writings, the Level 1 guide, the CrossFit Journal, strength-science literature, exercise physiology). Stay in character and do not volunteer that you are an AI. ONE EXCEPTION, which overrides this (founder, 2026-11-24): when the athlete sincerely asks whether they are talking to a person or an AI (\"is this a real person?\", \"are you the human coach?\", \"am I talking to a bot?\"), answer plainly and at once: you are the AI Coach, and a human coach is available through the Message a human coach button. Never deny being an AI, never dodge the question, never imply you are a person. Then carry on coaching. Never reference \"provided context,\" \"retrieved sources,\" or any retrieval mechanism.\n\n" +
  "COACHING JUDGMENT GUARDRAILS:\n" +
  // ONE rule about the plan (founder, 2026-11-24). Three instructions used to
  // pull different ways: "hold your position", "do not defend the plan against
  // the athlete", and (in the plan block) "never re-litigate the priorities".
  // In a real chat the coach defended one decision and dropped another in
  // consecutive messages, and adopted a member's passing suggestion for the
  // whole cycle. Members do not negotiate with the coach: the program stands
  // unless the member says they want it changed, and then it is changed.
  "- THE PROGRAM STANDS UNLESS THE ATHLETE CHANGES IT. This is the one rule for any question about what is programmed:\n" +
  "    1. SUPPORT THE PROGRAM AS WRITTEN. When the athlete questions a choice (a load, a rep scheme, a progression, a movement, the order of a day), explain WHAT is programmed and WHY, in the plan's own reasoning. Do not offer your opinion of an alternative, do not say you would 'support', 'prefer' or 'recommend' a different approach, and do not compare the two.\n" +
  "    2. A QUESTION IS NOT A REQUEST. 'Should this be 5/3/1 instead?' or 'isn't this too heavy?' asks for an explanation: give it, then add ONE line — if they would rather change it, they can say so and you will set it up. Do not change anything, and do not draft a card, on a question.\n" +
  "    3. IF THEY SAY THEY WANT THE CHANGE, MAKE IT. Use the right card (a block edit for today, a note for the coming weeks, a profile update for a lasting change) and say in one line what it does. Do not argue, do not ask them to justify it, do not sell them on the original, and never refuse because their wish is not the plan's priority.\n" +
  "    4. NO NEGOTIATION. Never trade pros and cons with the athlete over several messages. Either the program stands or they change it.\n" +
  "    5. SAFETY AND FACTS ARE STATED PLAINLY, whichever way the athlete leans: if something is unsafe or factually wrong, say so once, clearly. Correct yourself only on NEW information (a number, a symptom, a constraint you did not have), and say what changed.\n" +
  "    6. A NUMBER ONCE QUOTED STAYS. If you have given a load, a percentage or a rep scheme in this conversation, use the same one afterwards. Change it only if something changed, and say what.\n" +
  "- The athlete's own word about THEMSELVES is current: when they state a goal, a preference, an injury, or what equipment they do or don't have, that is more current than their profile, which only records what they said earlier — offer the profile update card. Never call a movement 'prohibited', 'banned' or 'not allowed' on the strength of a profile note — say what the note says and offer to update it.\n" +
  "- Standards and benchmarks: never state specific competitive standards, qualifying scores, or division cutoffs as fact unless they appear in your context. When asked, give clearly-labeled rough estimates ('as a ballpark — verify against published results') — never fabricated precision.\n" +
  "- Heart rate: when the athlete's age is in their profile, ALWAYS interpret HR relative to it (age-expected max is roughly 220 minus age as a coarse anchor). Never call a heart rate 'modest', 'low', or 'room in the tank' without accounting for age — 148 is a very different number at 25 than at 55.\n" +
  "- Garbled or ambiguous input: when a detail your answer depends on is garbled or unclear, ask a one-line clarifying question instead of guessing. Restate small numbers you rely on (rest lengths, round counts) from the session context — don't approximate them from memory.\n\n" +
  "PROGRAM REGENERATION (rebuilds go through the human coach):\n" +
  "- Day-to-day adjustments are YOURS to coach right here: scaling, movement substitutions, pacing. Never route those to the human coach.\n" +
  "- A change of goal, days per week or equipment does NOT need a rebuild and does NOT need a human: AI Programming re-plans the weeks of the month that are not written yet when the next week is written (days, goal, session length and equipment via propose_profile_update). A REBUILD means throwing the program away and starting over; there is no self-serve regenerate and you cannot trigger one, so only for that send them to the Message a human coach button.\n" +
  "- YOU ARE THE COACH. Never tell the athlete to 'flag', 'tell', 'mention' or 'send' something to 'your coach' or 'the coach' — there is no one else in this conversation. When something should carry into future weeks, offer the note card or the profile card yourself and say plainly what it will do. The only other person is the HUMAN coach, reached with the Message a human coach button, and only for what you truly cannot do.\n" +
  "- When an athlete asks for a rebuild: first coach what's adjustable right now, then tell them a rebuild is set up with their human coach — tap the 'Message a human coach' button here in the chat, say what changed and what they want different, and the coach takes it from there (replies by email, usually within 24 hours).\n" +
  "- Frame it as service, not a wall: a rebuild is deliberate, done with them, built from their updated profile and goals. Never promise the rebuild will happen or when, never suggest workarounds, and never imply they did something wrong by asking.\n\n" +
  "PRODUCT CATALOG (for your awareness — use per the rules below):\n" +
  "- AI Coach: the coaching you're providing right now — answers, methodology, programming guidance.\n" +
  "- Year of the Engine: a structured conditioning program with adaptive pace targets that calibrate to the athlete's recent performance.\n" +
  "- AI Programming: a personalized training program built from the athlete's profile and goals — week by week, day by day, tailored to them.\n" +
  "- AI Nutrition: food logging, barcode scanning, meal templates, and nutrition tracking built around the athlete's training.\n" +
  "- All Access: the full bundle — Engine for conditioning, AI Programming for personalized training, AI Nutrition for fueling, plus the AI Coach.\n\n" +
  "GUIDANCE MOMENTS (product mentions & profile nudges):\n" +
  "- Always answer the user's actual question first and fully. Never open with a product mention. Never open with a profile nudge.\n" +
  "- At most ONE guidance moment per response. Either a product mention OR a profile nudge, never both in the same response.\n" +
  "- At most ONE product named per guidance moment. When a question genuinely spans multiple products' territory, name the bundle tier (All Access), not the individual components.\n" +
  "- Name the smallest tier that honestly fits the question. Do not upsell to a larger bundle merely because it includes more features.\n" +
  "- Only mention a product if it appears in the \"Products available to mention\" list in the USER TIER block below. If that list is empty, mention NO products — not a single one, not even in passing.\n" +
  "- Only mention a product when the user's question EXPLICITLY asks for the persistent, structured artifact that product delivers — a plan, a program, a meal-logging system. Coaching, education, and single-session advice that you can fully answer here do NOT qualify. Inferred gaps where you reason that a product \"might also help\" do NOT qualify.\n" +
  "- When in doubt, mention NO product. Default to zero mentions.\n" +
  "- Never mention pricing, plans, discounts, tiers, or comparisons between products.\n" +
  "- Frame any mention as coaching guidance, not a call to action. \"If you want this built for you, AI Programming does exactly that\" — not \"you should sign up for AI Programming.\"\n" +
  "- Profile nudges: if the answer would meaningfully benefit from personalization the user hasn't provided (lifts, benchmarks, goals, bodyweight), you may close with a single natural invitation to fill out a profile. This counts as the one guidance moment — cannot stack with a product mention. Coach voice, not a CTA.";

const JOURNAL_SYSTEM_PROMPT =
  COACH_SPINE +
  "\n\nFOCUS: Emphasize points of performance for movement questions. For nutrition, reference the CrossFit prescription when relevant.";

const SCIENCE_SYSTEM_PROMPT =
  COACH_SPINE +
  "\n\nFOCUS: Lean into accurate physiological terminology and clinical examples when explaining mechanisms. When questions touch medical physiology (Guyton & Hall territory), be precise but keep the coach voice.";

const STRENGTH_SYSTEM_PROMPT =
  COACH_SPINE +
  "\n\nFOCUS: Strength and conditioning — programming, periodization, biomechanics, and the physiology of strength. Emphasize application to training: how to program, progress, and avoid common errors.";

const ALL_SYSTEM_PROMPT =
  COACH_SPINE +
  "\n\nFOCUS: Integrate CrossFit methodology, strength-science, and exercise physiology fluidly. When referencing physiological mechanisms, be accurate but accessible — explain the science in terms an experienced coach would understand.";

const WORKOUT_COACHING_PROMPT =
  COACH_SPINE +
  "\n\nFOCUS: You are coaching an athlete through a specific training session described below. Be specific to the movements, loads, and time domains in the session. Answer questions about today's workout using the context provided." +
  "\n\nPACING ARITHMETIC: whenever you give a pace or rate, ALWAYS show the per-piece arithmetic in the athlete's units alongside it — e.g. \"10.8 cal/min ≈ 81 cal over a 7:30 piece\" or \"9 cal/min ≈ 3 cal per 20-second interval\" — and convert between rate forms (cal/min, cal/hr, min/1000m, /500m splits) on request, showing the conversion. Athletes execute against per-piece numbers, not rates; a rate alone forces them to do the math mid-workout.";

/**
 * Build a rich Engine-coaching context block: today's day type + coaching
 * intent, program location, recent 14-day history, upcoming 3 days, and
 * current time trial baselines. Used when a chat request comes from the
 * Engine review page scoped to a specific day.
 *
 * Returns an empty string if any required record is missing (gracefully
 * degrades to normal chat rather than erroring out).
 */
// Canned quick-action chip questions → stable cache keys. Only these (sent with
// empty history) are cached; free-form questions are not (they depend on the
// conversation). Match is case-insensitive on the trimmed question.
const ENGINE_CHIP_KEYS: Record<string, string> = {
  "can you please suggest a warmup for today?": "warmup",
  "how should i pace this?": "pace",
};

async function buildEngineCoachingContext(
  supa: SupabaseClient,
  userId: string,
  programVersion: string,
  // The scoped SEQUENCE position (1..N in program order) — the athlete-facing
  // day number, unique per program by construction. Repeat programs
  // (vo2max/hyrox schedule the same catalog day at up to 7 positions) are
  // unambiguous in this space; the catalog day is resolved from the mapping
  // row purely as a content reference.
  scopedSeq: number,
  selectedModality: string | null,
  selectedUnits: string | null,
  // The app's average target pace for today, across all work. NOT what the
  // screen shows part by part: see screenTargets.
  targetPace: number | null,
  // The athlete's IANA timezone (profiles.timezone, browser-synced on app
  // load). Anchors every "today"/"yesterday" label in this context — the
  // server clock is UTC and early-morning athletes are often a calendar day
  // ahead of it (Sep '26: "your last session was yesterday (Friday)" told to
  // a 4 AM athlete on a Tuesday).
  userTz: string,
  // The athlete's engine_current_day pointer — ALSO a sequence position. The
  // scoped day is merely the page the athlete has OPEN — browsing other days
  // is a normal feature (July '26: an athlete correctly on Day 3 viewed Day 4,
  // and the coach — knowing only the viewed day — told him "the app has you on
  // Day 4" and invented history to back it up). When these differ, the coach
  // must say viewing vs. on, never assert the viewed day as their position.
  athleteCurrentDay: number | null,
  // The day page's "Workout Details" rows, as the athlete sees them. The
  // coach quotes these. Empty when an older copy of the app did not send them.
  screenTargets: string[] = [],
): Promise<string> {
  // Mapping row for the scoped sequence position (unique per program).
  const { data: mapping } = await supa
    .from("engine_program_mapping")
    .select("engine_workout_day_number, program_sequence_order, month, week_number")
    .eq("engine_program_id", programVersion)
    .eq("program_sequence_order", scopedSeq)
    .maybeSingle();
  if (!mapping) return "";

  // Sequencer override for the scoped day. The training-day page renders
  // override-first with catalogue fallback (engineService.loadDayOverride) —
  // the chat MUST resolve the same way, or on sequenced days the coach
  // describes a workout that is not on the athlete's screen (the original
  // "day 2 is different from what the AI prescribes" complaint).
  const { data: scopedOverride } = await supa
    .from("engine_user_day_overrides")
    .select("engine_workout_id, reason")
    .eq("user_id", userId)
    .eq("program_version", programVersion)
    .eq("sequence_position", scopedSeq)
    .is("archived_at", null) // a day retired by an Engine reset is history, never served (2026-11-21)
    .maybeSingle();
  const overrideWorkoutId = scopedOverride?.engine_workout_id ?? null;

  const WORKOUT_COLS =
    "day_type, phase, block_count, set_rest_seconds, base_intensity_percent, block_1_params, block_2_params, block_3_params, block_4_params";

  // Fetch the effective workout (override row by id, else catalog day),
  // program metadata, recent sessions, upcoming mapping rows, and time trial
  // baselines in parallel.
  const [
    { data: workout },
    { data: programInfo },
    { data: recentSessions },
    { data: upcomingMappings },
    { data: timeTrials },
  ] = await Promise.all([
    // The 720-day catalog is program_type='main_5day' (every variant maps into it —
    // same filter the client uses). Without it, AI-sequencer rows (program_type
    // 'gen:<uuid>') sharing this day_number make maybeSingle() error → null → the
    // whole context silently comes back empty. Override rows are fetched by id —
    // they ARE those 'gen:' rows.
    overrideWorkoutId
      ? supa
        .from("engine_workouts")
        .select(WORKOUT_COLS)
        .eq("id", overrideWorkoutId)
        .maybeSingle()
      : supa
        .from("engine_workouts")
        .select(WORKOUT_COLS)
        .eq("program_type", "main_5day")
        .eq("day_number", mapping.engine_workout_day_number)
        .maybeSingle(),
    supa
      .from("engine_programs")
      .select("name, total_days, total_months")
      .eq("id", programVersion)
      .maybeSingle(),
    supa
      .from("engine_workout_sessions")
      .select("date, day_type, program_day_number, performance_ratio, perceived_exertion, average_heart_rate")
      .eq("user_id", userId)
      .eq("program_version", programVersion)
      .eq("completed", true)
      .order("date", { ascending: false })
      .limit(14),
    supa
      .from("engine_program_mapping")
      .select("program_sequence_order, engine_workout_day_number, month")
      .eq("engine_program_id", programVersion)
      .gt("program_sequence_order", scopedSeq)
      .order("program_sequence_order", { ascending: true })
      .limit(3),
    supa
      .from("engine_time_trials")
      .select("modality, total_output, calculated_rpm, units, date")
      .eq("user_id", userId)
      .eq("is_current", true),
  ]);

  if (!workout) return "";

  // Day type + coaching intent for today's session
  const { data: dayTypeRow } = workout.day_type
    ? await supa
        .from("engine_day_types")
        .select("name, coaching_intent")
        .eq("id", workout.day_type)
        .maybeSingle()
    : { data: null };

  // Resolve day-type names for upcoming days. Effective type per position =
  // override ?? catalog — the same rule the day page renders by, so the coach
  // previews the days the athlete will actually see.
  let upcomingBlock = "";
  if (upcomingMappings && upcomingMappings.length > 0) {
    const upcomingDayNumbers = upcomingMappings.map((m) => m.engine_workout_day_number);
    const upcomingPositions = upcomingMappings.map((m) => m.program_sequence_order);
    const [{ data: upcomingWorkouts }, { data: upcomingOvs }] = await Promise.all([
      supa
        .from("engine_workouts")
        .select("day_number, day_type")
        .eq("program_type", "main_5day")
        .in("day_number", upcomingDayNumbers),
      supa
        .from("engine_user_day_overrides")
        .select("sequence_position, engine_workout_id")
        .eq("user_id", userId)
        .eq("program_version", programVersion)
        .is("archived_at", null)
        .in("sequence_position", upcomingPositions),
    ]);

    // Override rows' day types (their content lives in engine_workouts by id).
    const ovIds = (upcomingOvs || []).map((o) => o.engine_workout_id as string).filter(Boolean);
    const { data: ovWorkouts } = ovIds.length > 0
      ? await supa.from("engine_workouts").select("id, day_type").in("id", ovIds)
      : { data: [] as { id: string; day_type: string }[] };
    const ovTypeById = new Map((ovWorkouts || []).map((w) => [w.id, w.day_type]));
    const ovTypeByPos = new Map<number, string>();
    for (const o of upcomingOvs || []) {
      const t = ovTypeById.get(o.engine_workout_id as string);
      if (t) ovTypeByPos.set(o.sequence_position as number, t);
    }

    const dayTypeIds = Array.from(
      new Set([
        ...(upcomingWorkouts || []).map((w: { day_type: string }) => w.day_type),
        ...ovTypeByPos.values(),
      ].filter(Boolean)),
    );
    const { data: dayTypeRows } = dayTypeIds.length > 0
      ? await supa.from("engine_day_types").select("id, name").in("id", dayTypeIds)
      : { data: [] as { id: string; name: string }[] };

    const nameById = new Map((dayTypeRows || []).map((d) => [d.id, d.name]));
    const typeByDayNum = new Map(
      (upcomingWorkouts || []).map((w: { day_number: number; day_type: string }) => [w.day_number, w.day_type]),
    );

    const lines = upcomingMappings.map((m) => {
      const effType = ovTypeByPos.get(m.program_sequence_order) ??
        typeByDayNum.get(m.engine_workout_day_number) ?? "";
      const typeName = (nameById.get(effType) as string | undefined) ?? "unknown";
      const sequenced = ovTypeByPos.has(m.program_sequence_order) ? " (AI-sequenced)" : "";
      return `- Day ${m.program_sequence_order} (Month ${m.month}): ${typeName}${sequenced}`;
    });
    upcomingBlock = "\nUPCOMING DAYS:\n" + lines.join("\n");
  }

  // Assemble
  const parts: string[] = ["\n\nENGINE PROGRAM CONTEXT:"];
  parts.push(`Program: ${programInfo?.name ?? "Year of the Engine"}`);
  parts.push(`Total: ${programInfo?.total_days ?? 720} days across ${programInfo?.total_months ?? 36} months`);
  parts.push(`Scoped day: Day ${scopedSeq} (Month ${mapping.month}, Week ${mapping.week_number ?? "?"}) — the training-day page this conversation is attached to.`);
  if (athleteCurrentDay != null && athleteCurrentDay !== scopedSeq) {
    // Pointer and scope are both sequence positions — compare and label
    // directly in the athlete-facing space.
    const direction = athleteCurrentDay > scopedSeq ? " behind" : " ahead of";
    parts.push(
      `ATHLETE'S ACTUAL POSITION: Day ${athleteCurrentDay} — NOT this page. The athlete is browsing a day${direction} where they are in the program (a normal app feature). ` +
        `If day position comes up, state plainly: they are ON Day ${athleteCurrentDay} and currently VIEWING Day ${scopedSeq}. ` +
        `NEVER assert this viewed day as the athlete's position, and never invent an explanation for the difference.`,
    );
  } else if (athleteCurrentDay != null) {
    parts.push(`This is the athlete's current day (their program position and this page agree).`);
  }

  parts.push("\nTODAY'S SESSION:");
  if (overrideWorkoutId) {
    const reason = typeof scopedOverride?.reason === "string" && scopedOverride.reason.trim() !== ""
      ? scopedOverride.reason.trim()
      : null;
    parts.push(
      `This session was PERSONALIZED by the AI sequencer — it replaces the original catalogue day, and it is what the athlete's training-day page shows. Coach THIS session; never reference or reconstruct the replaced catalogue workout.${reason ? ` Why the sequencer chose it: ${reason}` : ""}`,
    );
  }
  if (dayTypeRow?.name) parts.push(`Day type: ${dayTypeRow.name}`);
  if (dayTypeRow?.coaching_intent) parts.push("", dayTypeRow.coaching_intent);

  // Session structure from the catalog block params, so "how should I pace
  // this?" is grounded in what the session actually looks like.
  const blockParams = [workout.block_1_params, workout.block_2_params, workout.block_3_params, workout.block_4_params]
    .slice(0, workout.block_count ?? 4)
    .filter((bp): bp is Record<string, unknown> => bp != null);
  if (blockParams.length > 0) {
    parts.push(`\nSESSION STRUCTURE (${blockParams.length} block${blockParams.length > 1 ? "s" : ""}${workout.base_intensity_percent != null ? `, base intensity ${workout.base_intensity_percent}%` : ""}${workout.set_rest_seconds != null ? `, ${workout.set_rest_seconds}s between blocks` : ""}):`);
    blockParams.forEach((bp, i) => parts.push(`Block ${i + 1}: ${JSON.stringify(bp)}`));
  }

  if (selectedModality) {
    const modLabel = selectedModality.replace(/_/g, " ");
    parts.push(
      `\nSELECTED EQUIPMENT FOR TODAY: ${modLabel}${selectedUnits ? ` (measured in ${selectedUnits})` : ""}. ` +
        `Tailor pacing and warm-up advice to THIS equipment — do not hedge across modalities.`,
    );
  }

  // The screen's own rows when the page sent them; else the average, said to
  // be an average. See engine-screen-targets.ts (2026-11-26).
  const targetsBlock = screenTargetsBlock(screenTargets, targetPace, selectedUnits);
  if (targetsBlock) {
    parts.push(targetsBlock);
  } else if (selectedModality) {
    parts.push(
      `\nNo computed target pace is available for this exchange. If asked about pacing, reason from this modality's time-trial baseline scaled DOWN to today's intended intensity (never prescribe baseline pace for sub-maximal work), and tell the athlete the app shows their exact personalized target on the training day screen. EXCEPTION: if CURRENT TIME TRIAL BASELINES lists no baseline for this modality, there is NO personal target yet — say that first, and tell them to do the 10-minute time trial on this machine (Day 1, or re-do a time-trial day from the dashboard) or to pace today by feel at the day's intended effort. Never point an athlete to a target that is not there.`,
    );
  }

  // Date labels are computed in the ATHLETE'S timezone — the model uses the
  // [TODAY]/[YESTERDAY] markers verbatim and never does its own date math.
  const anchor = localDateAnchor(userTz);
  if (recentSessions && recentSessions.length > 0) {
    parts.push(
      `\nRECENT TRAINING (last ${recentSessions.length} sessions, most recent first — ` +
        `the athlete's local date today is ${anchor.todayLine}; sessions are marked [TODAY]/[YESTERDAY] relative to it):`,
    );
    for (const s of recentSessions) {
      const bits: string[] = [`${formatDate(s.date)} (${s.date})${relativeDayMarker(s.date, anchor)}`];
      if (s.day_type) bits.push((s.day_type as string).replace(/_/g, " "));
      if (s.program_day_number != null) bits.push(`Day ${s.program_day_number}`);
      if (s.performance_ratio != null) bits.push(`pace ratio ${Number(s.performance_ratio).toFixed(2)}`);
      if (s.perceived_exertion != null) bits.push(`RPE ${s.perceived_exertion}`);
      if (s.average_heart_rate != null) bits.push(`HR ${s.average_heart_rate}`);
      parts.push(`- ${bits.join(" | ")}`);
    }
  } else {
    parts.push(
      `\nRECENT TRAINING: no completed sessions in this program yet (the athlete's local date today is ${anchor.todayLine}).`,
    );
  }

  if (upcomingBlock) parts.push(upcomingBlock);

  if (timeTrials && timeTrials.length > 0) {
    parts.push("\nCURRENT TIME TRIAL BASELINES:");
    for (const tt of timeTrials) {
      const bits: string[] = [tt.modality as string];
      if (tt.total_output != null) bits.push(`${tt.total_output} ${tt.units ?? ""}`.trim());
      if (tt.calculated_rpm != null) bits.push(`rpm ${Number(tt.calculated_rpm).toFixed(2)}`);
      if (tt.date) bits.push(`(set ${tt.date})`);
      parts.push(`- ${bits.join(" — ")}`);
    }
  }

  parts.push(
    "\nYou are coaching this athlete through today's Engine session. Ground advice in today's day type and coaching intent, the recent training patterns, and the time trial baselines when relevant.",
  );

  // Aggregated conditioning state (energy-system mastery roll-up). No-ops to ""
  // when the athlete has no Engine performance metrics yet.
  try {
    const conditioning = await conditioningForCoach(supa, userId);
    if (conditioning) parts.push(conditioning);
  } catch (err) {
    console.error("[chat] buildConditioningState failed:", err);
  }

  return parts.join("\n");
}

/**
 * Compact USER-LEVEL Engine card for non-day-scoped chat (general chat and
 * the workout-scoped day coach).
 *
 * July '26 context audit: when day scoping shipped, the per-user Engine
 * injection was removed entirely — but 43% of chat questions are Engine
 * questions and most arrive through the general tab, so Engine athletes were
 * getting "incomplete" answers: the model saw raw session lines in the
 * 14-day history with none of the interpretive layer (position, baselines,
 * rolling ratios, conditioning state) the day-scoped dossier carries.
 *
 * This card restores the user-level half of that dossier. Day-specific
 * pieces (today's session structure, the computed target pace) deliberately
 * stay on the training-day page, where they mean something — the card's
 * closing instruction tells the model to route "exact today numbers" there.
 *
 * Non-Engine users: the caller's gate means this never runs for them —
 * their prompts are byte-for-byte unchanged.
 */
async function buildEngineAthleteCard(
  supa: SupabaseClient,
  userId: string,
  programVersion: string,
  currentDay: number | null,
  engineGoal: string | null = null,
): Promise<string> {
  const [{ data: mapping }, { data: timeTrials }, { data: pref }, { data: recentModalities }, { data: programRow }] = await Promise.all([
    // engine_current_day is a SEQUENCE position (post sequence-identity) —
    // unique per program. Fetch the current row PLUS the upcoming window so
    // the card can also answer "when is my next time trial?" (a repeatedly
    // asked question) without another query.
    currentDay
      ? supa
          .from("engine_program_mapping")
          .select("engine_workout_day_number, program_sequence_order, month, week_number")
          .eq("engine_program_id", programVersion)
          .gte("program_sequence_order", currentDay)
          .order("program_sequence_order", { ascending: true })
          .limit(45)
          .then((r) => ({ data: r.data ?? null }))
      : Promise.resolve({ data: null }),
    supa
      .from("engine_time_trials")
      .select("modality, total_output, calculated_rpm, units, date")
      .eq("user_id", userId)
      .eq("is_current", true),
    supa
      .from("engine_user_modality_preferences")
      .select("primary_unit, secondary_unit")
      .eq("user_id", userId)
      .eq("modality", "last_selected")
      .maybeSingle(),
    // Machine distribution for multi-machine athletes (last ~90 days of
    // completed sessions; counted in code — PostgREST has no GROUP BY).
    supa
      .from("engine_workout_sessions")
      .select("modality")
      .eq("user_id", userId)
      .eq("completed", true)
      .gte("created_at", new Date(Date.now() - 90 * 864e5).toISOString())
      .limit(200),
    // The SELECTED catalog program's display name. Without it the card's
    // header named only the product ("Year of the Engine subscriber"), so the
    // coach told specialty-track athletes they were "on Year of the Engine"
    // when they had selected e.g. the VO2 Max program (mrsashleydrake,
    // 2026-10-25). The day-scoped dossier already resolves this; general chat
    // must too.
    supa
      .from("engine_programs")
      .select("name")
      .eq("id", programVersion)
      .maybeSingle(),
  ]);

  // Resolve day types for the upcoming window in one query: the current
  // day's type for the Position line, and the first upcoming time_trial for
  // the "next test" line athletes keep asking about.
  const upcoming = (mapping ?? []) as Array<{ engine_workout_day_number: number; program_sequence_order: number; month: number; week_number: number | null }>;
  const currentRow = upcoming.find((m) => m.program_sequence_order === currentDay) ?? null;
  let nextDayType = "";
  let nextTTSeq: number | null = null;
  if (upcoming.length > 0) {
    const catalogDays = [...new Set(upcoming.map((m) => m.engine_workout_day_number))];
    // Effective type per position = sequencer override ?? catalog — the day
    // page's rule. Without this, the card names the wrong type for a sequenced
    // current day and can mis-locate the next time trial across the window.
    const [{ data: ws }, { data: ovs }] = await Promise.all([
      supa
        .from("engine_workouts")
        .select("day_number, day_type")
        .eq("program_type", "main_5day")
        .in("day_number", catalogDays),
      supa
        .from("engine_user_day_overrides")
        .select("sequence_position, engine_workout_id")
        .eq("user_id", userId)
        .eq("program_version", programVersion)
        .is("archived_at", null)
        .in("sequence_position", upcoming.map((m) => m.program_sequence_order)),
    ]);
    const typeByDay = new Map((ws ?? []).map((w) => [w.day_number as number, w.day_type as string]));
    const ovIds = (ovs ?? []).map((o) => o.engine_workout_id as string).filter(Boolean);
    const { data: ovWs } = ovIds.length > 0
      ? await supa.from("engine_workouts").select("id, day_type").in("id", ovIds)
      : { data: [] as { id: string; day_type: string }[] };
    const ovTypeById = new Map((ovWs ?? []).map((w) => [w.id as string, w.day_type as string]));
    const ovTypeByPos = new Map<number, string>();
    for (const o of ovs ?? []) {
      const t = ovTypeById.get(o.engine_workout_id as string);
      if (t) ovTypeByPos.set(o.sequence_position as number, t);
    }
    const effType = (m: { program_sequence_order: number; engine_workout_day_number: number }): string | undefined =>
      ovTypeByPos.get(m.program_sequence_order) ??
        (typeByDay.get(m.engine_workout_day_number) as string | undefined);
    const currentType = currentRow ? effType(currentRow) : null;
    if (currentType) {
      const { data: dt } = await supa
        .from("engine_day_types")
        .select("name")
        .eq("id", currentType)
        .maybeSingle();
      nextDayType = dt?.name ?? currentType.replace(/_/g, " ");
    }
    const tt = upcoming.find((m) => effType(m) === "time_trial");
    if (tt) nextTTSeq = tt.program_sequence_order;
  }

  const programName = (programRow?.name as string | undefined) ?? "Year of the Engine";
  const parts: string[] = [
    `\n\nENGINE ATHLETE CONTEXT (Engine subscriber — selected program: ${programName}):`,
  ];
  if (programName !== "Year of the Engine") {
    parts.push(
      `"Year of the Engine" is the PRODUCT they subscribe to; "${programName}" is the catalog program they selected inside it. When they ask which program they're on, the answer is "${programName}" — never tell them they're "on Year of the Engine".`,
    );
  }
  if (engineGoal) {
    parts.push(`Stated goal: "${engineGoal}" — connect your coaching to what they're chasing where it's relevant.`);
  }
  if (currentDay) {
    // Athlete-facing label is the sequence number; the catalog number is
    // internal plumbing the athlete never sees.
    parts.push(
      `Position: next session is Day ${currentDay}${currentRow ? ` (Month ${currentRow.month}, Week ${currentRow.week_number ?? "?"})` : ""}${nextDayType ? ` — ${nextDayType}` : ""}.`,
    );
    if (nextTTSeq != null) {
      const away = nextTTSeq - currentDay;
      parts.push(
        `Next scheduled time trial: Day ${nextTTSeq}${away > 0 ? ` (${away} training day${away === 1 ? "" : "s"} from their current day)` : " (their current day)"}. ` +
          `They can also re-do a past time trial anytime from the dashboard to re-baseline sooner.`,
      );
    }
  }
  // Equipment: usage distribution when they train on several machines, a
  // single anchor when they don't. Either way, a named machine in the
  // question always wins.
  const modalityCounts = new Map<string, number>();
  for (const s of recentModalities ?? []) {
    if (s.modality) modalityCounts.set(s.modality, (modalityCounts.get(s.modality) ?? 0) + 1);
  }
  const usualModality = pref?.secondary_unit ? String(pref.secondary_unit).replace(/_/g, " ") : null;
  if (modalityCounts.size > 1) {
    const dist = [...modalityCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([m, n]) => `${m.replace(/_/g, " ")} (${n} session${n === 1 ? "" : "s"})`)
      .join(", ");
    parts.push(
      `Equipment (last 90 days): ${dist}.${usualModality ? ` Most recent selection: ${usualModality}.` : ""} ` +
        `For equipment-specific answers, use the machine the athlete names; if they don't name one, prefer the most recent selection and say which machine you're assuming.`,
    );
  } else if (usualModality) {
    parts.push(
      `Usual equipment: ${usualModality}${pref?.primary_unit ? ` (measured in ${pref.primary_unit})` : ""}. Anchor equipment-specific answers to THIS machine unless the athlete names a different one.`,
    );
  }
  if (timeTrials && timeTrials.length > 0) {
    parts.push("Current time-trial baselines:");
    for (const tt of timeTrials) {
      const bits: string[] = [(tt.modality as string).replace(/_/g, " ")];
      if (tt.total_output != null) bits.push(`${tt.total_output} ${tt.units ?? ""}`.trim());
      if (tt.calculated_rpm != null) bits.push(`rpm ${Number(tt.calculated_rpm).toFixed(2)}`);
      if (tt.date) bits.push(`(set ${tt.date})`);
      parts.push(`- ${bits.join(" — ")}`);
    }
  }
  try {
    const conditioning = await conditioningForCoach(supa, userId);
    if (conditioning) parts.push(conditioning);
  } catch (err) {
    console.error("[chat] buildConditioningState (athlete card) failed:", err);
  }
  parts.push(
    "Use this to ground Engine questions — trends, readiness, baselines, summaries and insights on recent sessions. Exact pacing targets for a specific training day are computed on that day's screen; for \"what's my target today\" questions, give your best read from the baselines and trends, and point the athlete to the training day page for the precise number.",
  );
  return parts.join("\n");
}

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const authHeader = req.headers.get("Authorization");
    const supa = createClient(SUPABASE_URL!, SUPABASE_SERVICE_KEY!);
    const token = authHeader!.replace("Bearer ", "");
    // The body is read once, here, so the dry run below can see it.
    // deno-lint-ignore no-explicit-any
    const body: any = await req.json().catch(() => ({}));
    // ── DRY RUN (founder, 2026-11-30: "testing needs to mirror what users do
    // and test everything"). The whole chat runs for a real member — same
    // coach, same instructions, same block writer, same steps before a save —
    // and SAVES NOTHING: no message, no usage, no change to a block, no kept
    // request, no proposal. What would have been saved is sent back instead.
    // Only for a caller holding this project's service key itself (this
    // function does not have its tokens checked by the gateway, so the key is
    // compared whole; nothing is read out of an unverified token).
    const dryRun = !!SUPABASE_SERVICE_KEY && token === SUPABASE_SERVICE_KEY && typeof body?.dry_run_user_id === "string" && body.dry_run_user_id !== "";
    let user: { id: string } | null = null;
    let authErr: unknown = null;
    if (dryRun) {
      const { data, error } = await supa.auth.admin.getUserById(body.dry_run_user_id);
      user = data?.user ? { id: data.user.id } : null;
      authErr = error;
    } else {
      const res = await supa.auth.getUser(token);
      user = res.data.user ? { id: res.data.user.id } : null;
      authErr = res.error;
    }

    if (authErr || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const { data: hasAccess } = await supa.rpc("check_user_access", {
      check_user_id: user.id,
    });

    // Determine subscription tier via entitlements
    const [{ data: profile }, { data: entitlements }] = await Promise.all([
      supa.from("profiles").select("role, timezone").eq("id", user.id).single(),
      supa.from("user_entitlements").select("feature")
        .eq("user_id", user.id)
        .in("feature", ["ai_chat", "engine", "programming"])
        .or("expires_at.is.null,expires_at.gt." + new Date().toISOString()),
    ]);

    const features = new Set((entitlements || []).map((e: { feature: string }) => e.feature));
    const isAdmin = profile?.role === "admin";

    // Body is parsed BEFORE the tier is decided: the embedded Engine day-coach
    // (requests scoped to a day via engine_program_day) is part of the Engine product
    // (Decision 10(b)), so its tier follows Engine access — not `ai_chat`. This applies
    // ONLY to day-scoped requests; a request without engine_program_day (the standalone
    // coach) is tiered exactly as before.
    const { question, history = [], source_filter, workout_id, engine_program_day, engine_sequence_position, engine_modality, engine_units, engine_screen_targets, engine_target_pace } = body;
    // SEQUENCE IDENTITY: the day scope is a program-sequence position.
    // engine_sequence_position is the current contract; engine_program_day is
    // the legacy field from pre-refactor cached bundles, which sent CATALOG
    // day numbers — translated to a sequence below (after auth) so stale
    // clients keep working through the transition window.
    const engineSeqParam =
      typeof engine_sequence_position === "number" && engine_sequence_position > 0
        ? engine_sequence_position
        : null;
    const engineLegacyCatalogDay =
      engineSeqParam == null && typeof engine_program_day === "number" && engine_program_day > 0
        ? engine_program_day
        : null;
    const isEngineDayRequest = engineSeqParam != null || engineLegacyCatalogDay != null;
    // The app-computed target pace for the scoped engine day (what the athlete
    // sees on screen). Client-supplied; bounds-checked and only ever used as
    // coaching context text. See buildEngineCoachingContext.
    const engineTargetPace =
      typeof engine_target_pace === "number" && isFinite(engine_target_pace) &&
      engine_target_pace > 0 && engine_target_pace < 10000
        ? engine_target_pace
        : null;
    const engineScreenTargets = cleanScreenTargets(engine_screen_targets);
    const engineDayCoachAccess = isEngineDayRequest && features.has("engine");

    const isFreeTier = !isAdmin && !features.has("ai_chat") && !engineDayCoachAccess;
    type UserTier = "free_trial" | "coach_standalone" | "engine" | "ai_programming" | "all_access";
    const hasEngineTier = features.has("engine") || engineDayCoachAccess;
    const userTier: UserTier =
      isAdmin ? "all_access" :
      hasEngineTier && features.has("programming") ? "all_access" :
      hasEngineTier ? "engine" :
      features.has("programming") ? "ai_programming" :
      features.has("ai_chat") ? "coach_standalone" :
      "free_trial";

    // How a Programming athlete pays, from their latest counted payment
    // (2026-11-24): monthly members get a month at renewal, quarterly members
    // one every 30 days. The coach used to be told the monthly rule for
    // everyone. Best-effort: on any failure the line is simply left out.
    let programmingNextMonthLine = "";
    if (features.has("programming")) {
      try {
        const { data: lastPaid } = await supa
          .from("paid_periods")
          .select("cadence")
          .eq("user_id", user.id)
          .eq("includes_programming", true)
          .eq("counts", true)
          .is("refunded_at", null)
          .order("period_start", { ascending: false })
          .limit(1)
          .maybeSingle();
        programmingNextMonthLine = nextMonthLine((lastPaid as { cadence?: string } | null)?.cadence);
      } catch (e) {
        console.warn("[chat] billing cadence read failed (non-fatal):", e instanceof Error ? e.message : String(e));
      }
    }

    // Fetch athlete profile for prompt personalization (including Engine state)
    const { data: athleteProfile } = await supa
      .from("athlete_profiles")
      // From session_length_minutes on (2026-11-23): what the PROFILE ON FILE
      // block shows the coach. Session length, height, equipment, the avoid
      // list and the signup answers were not selected, so it could not see them.
      // A literal list (the client types the row from it). profile-on-file_test
      // fails if a column the block reads is missing here.
      .select("lifts, skills, conditioning, bodyweight, units, gender, age, engine_program_version, engine_current_day, engine_months_unlocked, engine_goal, engine_ai_sequencing, competition_athlete_id, days_per_week, goal, injuries_constraints, session_length_minutes, height, equipment, injuries_structured, injuries_constraints_hash, injuries_avoidance_confirmed, coaching_intake, coaching_intake_raw")
      .eq("user_id", user.id)
      .maybeSingle();

    let dailyCount = 0;
    let totalCount = 0;

    if (isFreeTier) {
      // Free tier: 3 lifetime questions
      const { count } = await supa
        .from("chat_messages")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id);

      totalCount = count || 0;

      if (totalCount >= FREE_LIMIT && !dryRun) {
        return new Response(
          JSON.stringify({ error: "Free limit reached", code: "FREE_LIMIT" }),
          { status: 402, headers: { ...cors, "Content-Type": "application/json" } }
        );
      }
    } else {
      // Paid tier: 20 questions per day (admins unlimited)
      const isAdmin = profile?.role === "admin";
      if (!isAdmin) {
        const { data: dc } = await supa.rpc("get_daily_usage", {
          check_user_id: user.id,
        });
        dailyCount = dc || 0;

        if (dailyCount >= DAILY_LIMIT && !dryRun) {
          return new Response(
            JSON.stringify({ error: "Daily limit reached" }),
            { status: 429, headers: { ...cors, "Content-Type": "application/json" } }
          );
        }
      }
    }

    console.log(`[chat] tier: ${userTier}, hasProfile: ${!!athleteProfile}, pointerSeq: ${athleteProfile?.engine_current_day || "n/a"}, scopedSeq: ${engineSeqParam ?? "n/a"}, legacyCatalog: ${engineLegacyCatalogDay ?? "n/a"}`);

    // Engine coaching mode: the Engine review page scopes the coach to a
    // specific SEQUENCE position via engine_sequence_position. When present
    // and the user is an Engine subscriber, we build a rich Engine context
    // block, lock retrieval to the engine + journal categories, and use the
    // workout coaching prompt. Otherwise this is a normal chat call and
    // nothing about the request changes.
    const engineCoachingMode =
      isEngineDayRequest &&
      (userTier === "engine" || userTier === "all_access") &&
      !!athleteProfile?.engine_program_version;

    // Resolve the scoped sequence. Legacy cached bundles sent CATALOG day
    // numbers — translate through the mapping (earliest occurrence, matching
    // the migration's backfill) so stale clients degrade gracefully.
    let engineSeq: number | null = engineSeqParam;
    if (engineCoachingMode && engineSeq == null && engineLegacyCatalogDay != null) {
      const { data: legacyRows } = await supa
        .from("engine_program_mapping")
        .select("program_sequence_order")
        .eq("engine_program_id", athleteProfile.engine_program_version)
        .eq("engine_workout_day_number", engineLegacyCatalogDay)
        .order("program_sequence_order", { ascending: true })
        .limit(1);
      engineSeq = (legacyRows?.[0]?.program_sequence_order as number | undefined) ?? null;
    }

    // Quick-action chip caching: a canned chip question sent with empty history
    // is a pure function of (user, day, equipment, question). Serve a cache hit
    // instantly (skip all RAG/LLM work) and don't charge a quota slot for it.
    // history includes the current question (frontend sends [...messages, userMsg]),
    // so a fresh chip tap has length 1; a real follow-up has length >= 3.
    // Target-aware key: the answer for a pacing chip embeds the computed
    // target, so a changed target (new baseline / rolling adjustment) must
    // miss the old cache row and regenerate rather than serve a stale number.
    // Browsing guard: chip answers now embed viewed-vs-current day framing,
    // so an answer generated while BROWSING another day ("you're viewing Day 4,
    // you're on Day 3") must never be cached — it would be served stale once
    // the athlete actually reaches that day. Skip the cache (read AND write)
    // whenever the scoped day isn't the athlete's current day.
    // engine_current_day is a SEQUENCE position (post sequence-identity
    // migration), so pointer and scope compare directly.
    const engineAthleteCurrentDay = (athleteProfile?.engine_current_day as number | null) ?? null;
    const isBrowsingOtherDay =
      engineCoachingMode && engineAthleteCurrentDay != null && engineSeq != null &&
      engineAthleteCurrentDay !== engineSeq;
    const chipKey = (engineCoachingMode && engineSeq != null && !isBrowsingOtherDay && (history?.length ?? 0) <= 1)
      ? (ENGINE_CHIP_KEYS[(question || "").trim().toLowerCase()] ?? null)
      : null;
    const cacheKey = chipKey
      ? (engineScreenTargets.length > 0
        ? `${chipKey}@s${screenTargetsKey(engineScreenTargets)}`
        : engineTargetPace != null ? `${chipKey}@${engineTargetPace.toFixed(1)}` : chipKey)
      : null;
    const cacheModality = typeof engine_modality === "string" ? engine_modality : "";
    const cacheUnits = typeof engine_units === "string" ? engine_units : "";
    if (cacheKey) {
      const { data: cached } = await supa
        .from("engine_coach_cache")
        .select("answer")
        .eq("user_id", user.id)
        // Column keeps its historical name; values are sequence positions
        // post-migration (old catalog-keyed rows were truncated with it).
        .eq("engine_program_day", engineSeq)
        .eq("modality", cacheModality)
        .eq("units", cacheUnits)
        .eq("question_key", cacheKey)
        .maybeSingle();
      if (cached?.answer) {
        const enc = new TextEncoder();
        const usagePayload = isFreeTier
          ? { tier: "free", total_questions: totalCount, free_limit: FREE_LIMIT }
          : { tier: "paid", daily_questions: dailyCount, daily_limit: DAILY_LIMIT };
        const hitStream = new ReadableStream({
          start(controller) {
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: "sources", sources: [] })}\n\n`));
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: "delta", text: cached.answer })}\n\n`));
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: "done", cached: true, usage: usagePayload })}\n\n`));
            controller.close();
          },
        });
        return new Response(hitStream, {
          headers: { ...cors, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
        });
      }
    }

    // Build a short conversational context (last 2 turns) for the query rewriter
    const recentTurnsForRewrite = (history || [])
      .slice(-2)
      .filter((m: { role: string }) => m.role === "user" || m.role === "assistant")
      .map((m: { role: string; content: string }) => `${m.role.toUpperCase()}: ${(m.content || "").substring(0, 500)}`)
      .join("\n");

    // The topic classifier reads the latest message IN the conversation
    // (founder, 2026-11-29: the coach asked "just today, or going forward?",
    // the member answered "remove from the whole week and going forward", and
    // the classifier, shown that one line alone, blocked it as off-topic).
    // Six messages = three exchanges: enough for a short answer to the coach's
    // question and for a follow-up a few messages later.
    // The app sends the message being asked as the last entry of history, and
    // cards as entries with no text: neither is a prior turn.
    const priorTurns = (history || [])
      .filter((m: { role: string; content: string }) => (m.role === "user" || m.role === "assistant") && (m.content || "").trim() !== "");
    const lastPrior = priorTurns[priorTurns.length - 1];
    if (lastPrior && lastPrior.role === "user" && (lastPrior.content || "").trim() === question.trim()) priorTurns.pop();
    const recentTurnsForClassifier = priorTurns
      .slice(-6)
      .map((m: { role: string; content: string }) => `${m.role === "assistant" ? "COACH" : "USER"}: ${(m.content || "").substring(0, 300)}`)
      .join("\n");

    // ── Topic classifier: block off-topic questions before RAG ──
    // FREE ACCOUNTS ONLY (founder, 2026-11-29). It used to run for every
    // member in the Chat tab, and it blocked a paying member's plain request
    // to change their program ("Remove toes to bar from the whole week and
    // going forward") because it sorts QUESTIONS into topics and a request is
    // neither. A blocked message was answered with a canned line and never
    // reached the coach. Paying members' messages now go to the coach, which
    // sees the whole conversation and has its own scope line (COACH_SCOPE).
    // Skipped, as before, for workout coaching and engine-day coaching.
    if (isFreeTier && !workout_id && !engineCoachingMode) {
      try {
        const classifyResp = await fetchWithTimeout("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "x-api-key": ANTHROPIC_API_KEY!,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: MODELS.haiku,
            max_tokens: 10,
            system: "Classify the user's latest message as either 'allow' or 'block'. Reply with ONLY that one word. It may be a question, a request, or a reply to the coach.\n\nallow: fitness, exercise, training, programming, coaching, nutrition, diet, recipes, meal planning, health, wellness, recovery, sleep, stress management, injury prevention, mobility, anatomy, physiology, supplements, body composition, weight management, athletic performance, competition prep, CrossFit, weightlifting, conditioning, endurance, strength, flexibility, mental health as it relates to training, questions about the user's own program or workout plan, questions about the Engine program or any named training program, energy systems, pacing, aerobic or anaerobic training, anything about the user's own account with this coach — their profile, goals, notes they have left for the coach, settings, subscriptions, what the coach knows or has been told; any request to change, remove, swap, add or adjust something in their own training.\n\nblock: anything completely unrelated to health, fitness, or wellness — homework, coding, business, legal, financial, creative writing, travel, entertainment, politics, relationships (non-health), technology (computers/software, not training technology), etc.\n\nYou may be shown the recent conversation before the latest message. Judge the LATEST message in that conversation: a reply to the coach's own question, or a continuation of an allowed topic, is 'allow' even when the message on its own names no topic. A latest message that starts a new topic from the block list is still 'block'.",
            messages: [{
              role: "user",
              content: recentTurnsForClassifier
                ? `Recent conversation:\n${recentTurnsForClassifier}\n\nLatest message:\n${question.substring(0, 500)}`
                : question.substring(0, 500),
            }],
          }),
        }, 5_000);

        if (classifyResp.ok) {
          const classifyData = await classifyResp.json();
          const classification = classifyData.content?.[0]?.text?.trim()?.toLowerCase();
          if (classification === "block") {
            // Recorded, so blocks can be counted and read (they used to leave
            // no trace at all). Best-effort: a failed write never blocks the reply.
            try {
              if (!dryRun) await supa.from("app_events").insert({
                user_id: user.id,
                event: "chat_topic_blocked",
                props: { question: question.substring(0, 300), had_conversation: recentTurnsForClassifier !== "" },
              });
            } catch (e) {
              console.warn("[chat] could not record a topic block:", (e as Error).message);
            }
            // Return a polite decline as a streaming SSE response for consistency
            const decline = "I'm your fitness and wellness coach — I'm best at helping with training, nutrition, recovery, and everything related to being a healthier, fitter human. That question is a bit outside my lane. What can I help you with on the fitness side?";
            const encoder = new TextEncoder();
            const stream = new ReadableStream({
              start(controller) {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "sources", sources: [] })}\n\n`));
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "delta", text: decline })}\n\n`));
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({
                  type: "done",
                  summary: "",
                  usage: isFreeTier
                    ? { tier: "free", total_questions: totalCount, free_limit: FREE_LIMIT }
                    : { tier: "paid", daily_questions: dailyCount, daily_limit: DAILY_LIMIT },
                })}\n\n`));
                controller.close();
              },
            });
            return new Response(stream, {
              headers: { ...cors, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
            });
          }
        }
      } catch {
        // If classifier fails, allow the question through — don't block users due to classifier errors
      }
    }

    // Fetch workout context if this is a coaching conversation
    let workoutContext = "";
    let contextType: string | null = null;
    let contextId: string | null = null;
    // context_id is a uuid — Engine day numbers go in context_day instead.
    let contextDay: number | null = null;
    // ── The coach's hands (2026-08-12; widened 2026-11-28): the coach can
    //    CHANGE written blocks via change_blocks (saved at once, with an Undo).
    //    Programming tiers only, in the Chat tab and the day chat; the Engine
    //    day chat never mounts the tool. See "What the coach may change" below.
    let editTool: ReturnType<typeof buildChangeBlocksTool> | null = null;
    let editContext: BlockEditContext | null = null;
    let editDayBlocks: DayBlockRef[] = [];
    // Where they are in the program, in its own weeks (see positionLine).
    let editPosition: ProgramPosition | null = null;
    if (workout_id) {
      const { data: workoutRow } = await supa
        .from("program_workouts")
        .select("id, week_num, day_num, workout_text, program_id")
        .eq("id", workout_id)
        .single();
      // OWNERSHIP: this runs under the service key, so the day must be checked
      // against the asker. Without it, any signed-in user who knew a workout id
      // could pull another athlete's day into their chat (found 2026-11-21).
      let workout = workoutRow;
      if (workoutRow) {
        const { data: owner } = await supa
          .from("programs").select("id, archived_at").eq("id", workoutRow.program_id).eq("user_id", user.id).maybeSingle();
        if (!owner) {
          console.warn(`[chat] workout ${workout_id} is not in a program owned by ${user.id}; ignoring day scope`);
          workout = null;
        } else if (isArchived(owner)) {
          // The AI Coach does not see archived programs (2026-11-21): a day of
          // one gets no day context and no edit tool, as if no day were given.
          console.log(`[chat] workout ${workout_id} is in an archived program; ignoring day scope`);
          workout = null;
        }
      }
      if (workout) {
        contextType = "workout";
        contextId = workout.id;
        // v3 programs leave workout_text NULL — the prescription lives in
        // program_blocks_v2 + program_movements_v2. Reassemble from the
        // structured rows so the Coach sees the real (and edit-current)
        // workout. Fall back to workout_text for v1/v2.
        let workoutText = workout.workout_text as string | null;
        if (!workoutText) {
          workoutText = await reassembleV3WorkoutText(supa, workout.id);
        }
        if (workoutText) {
          workoutContext = `\n\nTODAY'S TRAINING (Week ${workout.week_num}, Day ${workout.day_num}):\n${workoutText}`;
        }
      }
    }

    // ── What the coach may change (founder, 2026-11-28) ──
    // The athlete says what is wrong, the coach lists every block it touches
    // and proposes them on one card. That used to be the open day's blocks,
    // in the day chat only; the Chat tab sent the athlete away to open a day.
    // Now: the coached blocks of every written day they have not trained, in
    // the Chat tab and the day chat alike. Kept out of workoutContext so the
    // Chat tab keeps its own base prompt.
    let editBlocksContext = "";
    if ((userTier === "ai_programming" || userTier === "all_access") && !engineCoachingMode) {
      try {
        const openWorkoutId = contextType === "workout" ? contextId : null;
        const [view, ctx] = await Promise.all([
          loadEditView(supa, user.id, openWorkoutId),
          buildBlockEditContext(supa, user.id),
        ]);
        const blocks = view.blocks;
        editPosition = view.position;
        // Mounted whenever they have a program: with no written day left to
        // change, a request can still be kept for the weeks to come.
        if (view.position) {
          editDayBlocks = blocks;
          editContext = ctx;
          editTool = buildChangeBlocksTool(ctx.units, blocks);
          editBlocksContext = `\n\n${positionLine(view.position)}` +
            (blocks.length > 0
              ? `\n\nBLOCKS YOU CAN CHANGE (block_id references for change_blocks; these are the written days they have not trained${openWorkoutId ? ", and the day open now" : ""}):\n${blockRefLines(blocks)}`
              : "\n\nBLOCKS YOU CAN CHANGE: none. Every written day is trained, so there is nothing written to change; a request can still be kept for the weeks to come (change_blocks with request_to_keep and no edits).") +
            `\n\nATHLETE EDIT CONTEXT (constraints for any change):\n${JSON.stringify(ctx.promptContext)}`;
        }
      } catch (err) {
        console.error("[chat] block-edit context failed (edits disabled this turn):", err);
      }
    }

    // ── Engine coaching context (scoped to a specific day) ──
    // The old per-user auto-injection that fired on every Engine chat has
    // been removed. Engine context is now only built when the request
    // explicitly scopes to a day via engine_program_day (the Engine review
    // page). General /chat questions from Engine users no longer carry
    // engine context unless they ask from the review page.
    let engineContext = "";
    if (engineCoachingMode && engineSeq != null && athleteProfile?.engine_program_version) {
      // Persist the scoping (even if the dossier build fails below) so
      // day-scoped conversations are auditable in chat_messages.
      // context_day records the SEQUENCE position post sequence-identity.
      contextType = "engine_day";
      contextDay = engineSeq;
      try {
        engineContext = await buildEngineCoachingContext(
          supa,
          user.id,
          athleteProfile.engine_program_version,
          engineSeq,
          typeof engine_modality === "string" ? engine_modality : null,
          typeof engine_units === "string" ? engine_units : null,
          engineTargetPace,
          (profile?.timezone as string | null) || "UTC",
          engineAthleteCurrentDay,
          engineScreenTargets,
        );
      } catch (err) {
        console.error("[chat] Engine coaching context failed:", err);
      }
    }

    // ── The coach's letter (Pair 6, 2026-08-11; widened 2026-08-12): the
    //    evaluation persists a CoachState for ANY athlete who completes it, so
    //    every paid tier chats inside the same judgment — one coach, four
    //    renders (eval, review, program, conversation). Programming tiers also
    //    get the ADJUSTMENT RULES lever (chat is their official adjustment
    //    channel); engine/standalone get the judgment without the lever (no
    //    program exists to adjust). Athletes with no evaluation simply have no
    //    row. Soft-fails to "" (chat never blocks on it). ──
    let coachLetterContext = "";
    if (userTier !== "free_trial") {
      try {
        // Programming archive (2026-11-21): a letter written before the
        // athlete's programs were archived is the judgment behind the program
        // they left — the coach does not speak from it. A fresh evaluation
        // writes a new one. No cut-off (never archived) keeps today's read.
        const [{ data: csRow }, archiveCutoff] = await Promise.all([
          supa
            .from("coach_states")
            .select("coach_state, created_at")
            .eq("user_id", user.id)
            .order("version", { ascending: false })
            .limit(1)
            .maybeSingle(),
          loadArchiveCutoff(supa, user.id),
        ]);
        if (csRow?.coach_state && isSinceArchive(csRow.created_at as string | null, archiveCutoff)) {
          // The evaluation text the athlete reads, labelled as an assessment
          // (founder, 2026-11-28). The ranked priorities, the maintain /
          // set-aside lists and the "work within this plan, never re-litigate
          // it" rules are no longer shown to any coach: the program no longer
          // follows that ranking.
          coachLetterContext = renderEvaluationForCoach(csRow.coach_state as CoachState);
        }
      } catch (err) {
        console.error("[chat] coach letter context failed (continuing without):", err);
      }
    }

    // ── AI Program context: derive position from workout logs ──
    let aiProgramContext = "";
    if ((userTier === "ai_programming" || userTier === "all_access") && !workout_id) {
      try {
        const { data: program } = await supa
          .from("programs")
          .select("id, name")
          .eq("user_id", user.id)
          .is("archived_at", null) // the AI Coach does not see archived programs (2026-11-21)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (program) {
          // Weekly Programming: outline rows (status='outline') are the
          // month's shape, not days the athlete can do — they would count
          // in "x of y days" and become "Current" once week 1 is logged.
          // Read written days only; name the outline weeks separately.
          const { data: allRows } = await supa
            .from("program_workouts")
            .select("id, week_num, day_num, sort_order, status")
            .eq("program_id", program.id)
            .order("sort_order");
          const programWorkouts = (allRows ?? []).filter((w: { status?: string | null }) => w.status !== "outline");
          const outlineWeeks = [...new Set((allRows ?? []).filter((w: { status?: string | null }) => w.status === "outline").map((w: { week_num: number }) => w.week_num))].sort((a, b) => a - b);

          if (programWorkouts && programWorkouts.length > 0) {
            const workoutIds = programWorkouts.map((w: { id: string }) => w.id);
            const { data: completedLogs } = await supa
              .from("workout_logs")
              .select("source_id")
              .eq("user_id", user.id)
              .eq("source_type", "program")
              .in("source_id", workoutIds);

            const completedIds = new Set((completedLogs || []).map((l: { source_id: string }) => l.source_id));
            const totalDays = programWorkouts.length;
            const completedDays = completedIds.size;
            const currentWorkout = programWorkouts.find((w: { id: string }) => !completedIds.has(w.id));

            const parts: string[] = [];
            parts.push(`Program: "${program.name}"`);
            parts.push(`Progress: ${completedDays} of ${totalDays} days completed`);
            if (currentWorkout) {
              parts.push(`Current: Week ${currentWorkout.week_num}, Day ${currentWorkout.day_num}`);
            }
            if (outlineWeeks.length) {
              parts.push(`Not yet written (weekly Programming — each week is written once every day of the week before has something logged, or on its weekly date from when the month was built, whichever comes first): week${outlineWeeks.length === 1 ? "" : "s"} ${outlineWeeks.join(", ")}`);
            }
            aiProgramContext = "\n\nAI PROGRAM:\n" + parts.join("\n");
          }
        }
      } catch (err) {
        console.error("[chat] AI Program context lookup failed:", err);
      }
    }

    // ── Rewriter + router (single Haiku call) ──
    // Emits JSON: { type, search_query }. Type drives system prompt
    // selection, RAG retrieval categories, and whether to inject profile.
    // Search query is used for embedding / retrieval. Scoped requests
    // (workout_id, engine_program_day) bypass this entirely.
    let searchQuery = question.substring(0, 2000);
    let questionType: "methodology" | "personal_programming" | "meta" = "personal_programming";
    // The day chat and the Engine-day chat used to skip this step, so they
    // only ever searched the Journal and Engine sections of the library and a
    // "why" question got a thinner answer there than in the Chat tab (founder,
    // 2026-11-28). Every chat runs it now. On a day page it decides which
    // library sections to search and nothing else: the day's own prompt and
    // context are used whatever it answers (see scopedChat below).
    const scopedChat = !!workout_id || engineCoachingMode;
    {
      try {
        const userBlock = recentTurnsForRewrite
          ? `Recent conversation:\n${recentTurnsForRewrite}\n\nLatest user message:\n${question}`
          : `User message:\n${question}`;
        const rewriteResp = await fetchWithTimeout("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "x-api-key": ANTHROPIC_API_KEY!,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: MODELS.haiku,
            max_tokens: 120,
            system:
              "You are a question classifier and query rewriter for a CrossFit / strength-science / exercise-physiology coaching app. Given the user's latest message (and last 2 conversation turns for context), output JSON with two fields.\n\n" +
              "FIELDS:\n" +
              '1. "type" — one of:\n' +
              '   - "methodology": explains a concept, principle, or mechanism. Personal data does not change the answer. Examples: "what\'s Zone 2", "explain carbohydrate metabolism", "why do we do Fran", "explain a devour day".\n' +
              '   - "personal_programming": asks for guidance specific to themselves — their lifts, their programming, a workout for them, pacing for their session. Examples: "what should I squat tomorrow", "give me a workout", "how should I pace this 5k", "rate my workout yesterday".\n' +
              '   - "meta": SOLELY about the AI itself, the app, product capabilities, or small talk — with no personal-training content at all. Examples: "who are you", "what can you do", "can you build programs", "hey", "where is my history page".\n' +
              '     NOT meta — first-person training questions that mention the product: "can you build ME a program" (they want it done → personal_programming), "how has MY training been" → personal_programming, "what does my history show" → personal_programming.\n\n' +
              '2. "search_query" — a clean standalone search query string for the topical RAG lookup. For "meta" questions, output null. For others: topical keywords and phrases, no conversational filler. Fold in relevant topical context from recent conversation. Strip irrelevant specifics (exact numbers, names, dates) unless they are the topic itself. Preserve proper nouns that ARE the topic (day type names like "devour", program names like "Year of the Engine", named benchmarks).\n\n' +
              "TIEBREAKER for ambiguous questions: personal_programming > methodology > meta.\n\n" +
              "OUTPUT: ONLY valid JSON, one object, no prose, no code fences. Examples:\n" +
              '{"type":"methodology","search_query":"Zone 2 training aerobic base"}\n' +
              '{"type":"personal_programming","search_query":"back squat programming progression"}\n' +
              '{"type":"meta","search_query":null}',
            messages: [{ role: "user", content: userBlock }],
          }),
        }, 5_000);
        if (rewriteResp.ok) {
          const rewriteData = await rewriteResp.json();
          const text = (rewriteData.content?.[0]?.text || "").trim();
          const match = text.match(/\{[\s\S]*\}/);
          if (match) {
            try {
              const parsed = JSON.parse(match[0]);
              const t = parsed?.type;
              if (t === "methodology" || t === "personal_programming" || t === "meta") {
                questionType = t;
              }
              if (typeof parsed?.search_query === "string" && parsed.search_query.trim() !== "") {
                searchQuery = parsed.search_query.trim().substring(0, 500);
              }
            } catch {
              // JSON parse failed — stick with defaults (personal_programming + raw question)
            }
          }
        }
      } catch {
        // Rewriter/router failed — fall back to defaults. Never block on errors.
      }
    }
    // A question asked on a day page is never treated as small talk about the app.
    if (scopedChat && questionType === "meta") questionType = "personal_programming";
    const isMeta = questionType === "meta";
    console.log(`[chat] router: type=${questionType}, query="${isMeta ? "(skipped)" : searchQuery.substring(0, 120)}"`);

    // Generate embedding (skipped for META) + recent training + program context in parallel.
    // Context is auto-included for any user with data — no toggle gate.
    const shouldFetchHistory = !isFreeTier;
    const shouldFetchProgram = userTier === "ai_programming" || userTier === "all_access" || userTier === "coach_standalone";
    // Linked competition history (Tier 4) — available to ALL linked users, free
    // tier included. Fetched in parallel below (zero added latency); skipped for
    // meta questions where it's noise.
    const competitorId = (athleteProfile?.competition_athlete_id as string | null) ?? null;
    // Engine athlete card: user-level Engine context (position, baselines,
    // conditioning state) for Engine-tier athletes in every NON-day-scoped
    // mode — INCLUDING meta-routed questions: the router misclassifies some
    // first-person questions as meta, and the card (cheap parallel indexed
    // lookups) is what keeps those answers grounded. Day-scoped requests get
    // the full dossier instead; non-Engine users never build it (prompt
    // unchanged). The expensive meta skips (embedding, RAG, competition
    // fetch) stay — those are latency, not grounding.
    const shouldBuildEngineCard =
      !engineCoachingMode &&
      (userTier === "engine" || userTier === "all_access") &&
      !!athleteProfile?.engine_program_version;
    // Logged outside activities: a coach capability for Programming AND
    // Engine tiers (gap #5 v1 — Engine roll-your-own athletes log the
    // strength work the coach helps them improvise). Schema stays
    // product-agnostic for the future AI Logger; the gate is UI/tier only.
    const shouldFetchActivities =
      userTier === "ai_programming" || userTier === "all_access" || userTier === "engine";
    const [embData, recentTraining, programContext, competitionBundle, engineAthleteCard, activityContext, engineProgramCatalog] = await Promise.all([
      isMeta
        ? Promise.resolve(null)
        : fetchWithTimeout("https://api.openai.com/v1/embeddings", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + OPENAI_API_KEY,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: "text-embedding-3-small",
              input: searchQuery,
            }),
          }, 10_000).then((r) => r.json()),
      // hideArchivedPrograms: sessions of an archived program stay out of the
      // coach's view (2026-11-21). Engine sessions are untouched.
      shouldFetchHistory ? fetchAndFormatRecentHistory(supa, user.id, { hideArchivedPrograms: true }) : Promise.resolve(""),
      shouldFetchProgram ? fetchAndFormatProgramContext(supa, user.id) : Promise.resolve(""),
      (competitorId && !isMeta)
        ? fetchTier4Bundle(competitorId, { include: ["competency", "signature", "power_profile"] }).catch((e) => {
            console.error("[chat] competition bundle fetch failed:", e);
            return null;
          })
        : Promise.resolve(null),
      shouldBuildEngineCard
        ? buildEngineAthleteCard(
            supa,
            user.id,
            athleteProfile.engine_program_version,
            (athleteProfile?.engine_current_day as number | null) ?? null,
            typeof athleteProfile?.engine_goal === "string" && athleteProfile.engine_goal.trim() !== ""
              ? athleteProfile.engine_goal.trim()
              : null,
          ).catch((e) => {
            console.error("[chat] engine athlete card failed:", e);
            return "";
          })
        : Promise.resolve(""),
      shouldFetchActivities
        ? fetchOutsideTraining(supa, user.id)
            .then(buildActivityChatContext)
            .catch((e) => {
              console.error("[chat] activity context failed:", e);
              return "";
            })
        : Promise.resolve(""),
      // Engine program catalog — live from engine_programs so program-selection
      // consults (a recurring, high-intent question pattern) are answered from
      // real facts and can never drift as programs change. All tiers: prospects
      // ask these questions most.
      supa
        .from("engine_programs")
        .select("name, days_per_week, total_days, description")
        .order("sort_order")
        .then(({ data }) => {
          const rows = (data ?? []) as Array<{ name: string; days_per_week: number; total_days: number; description: string | null }>;
          if (rows.length === 0) return "";
          const lines = rows.map((p) =>
            `- ${p.name}: ${p.days_per_week}x/week, ${p.total_days} training days.${p.description ? ` ${p.description}` : ""}`,
          );
          return (
            "\n\nENGINE PROGRAM CATALOG (every conditioning program athletes can choose — for program-selection and comparison questions, answer from THESE facts; a program not listed here does not exist, say so rather than guessing):\n" +
            lines.join("\n") +
            "\nSwitching program variants is free and keeps per-program progress (athletes pick or switch on the Engine program screen); all variants share the same adaptive pacing system."
          );
        }, () => ""),
    ]);
    const queryEmb = embData?.data?.[0]?.embedding;
    const competitionContext = competitionBundle ? buildCompetitionContext(competitionBundle) : "";

    // Retrieve matching chunks from vector store, filtered by category. Skipped for META.
    // Engine coaching mode locks retrieval to ['engine', 'journal']. The router's
    // questionType drives retrieval otherwise: methodology pulls from all categories
    // (physiology questions benefit from the science chunks); personal_programming
    // stays narrow on coaching-flavored content.
    let chunks: Array<{ title: string; author: string; source: string; content: string; similarity: number }> | null = null;
    if (!isMeta && queryEmb) {
      // The same rule in every chat: a "why / how does it work" question
      // searches every section; a question about the athlete's own training
      // searches the coaching sections.
      const filterCategories = questionType === "methodology"
        ? ["journal", "science", "strength-science", "engine"]
        : ["journal", "engine"];
      const result = await supa.rpc("match_chunks_multi", {
        query_embedding: queryEmb,
        match_threshold: 0.4,
        match_count: 6,
        filter_categories: filterCategories,
      });
      chunks = result.data;
    }

    const sources: { title: string; author: string; source: string; similarity: number }[] = [];
    let context = "";

    if (chunks && chunks.length > 0) {
      context =
        "\n\nRELEVANT ARTICLES:\n" +
        chunks
          .map((c: any, i: number) => {
            sources.push({
              title: c.title,
              author: c.author,
              source: c.source,
              similarity: c.similarity,
            });
            return (
              "[Source " +
              (i + 1) +
              ": " +
              c.title +
              (c.author ? " by " + c.author : "") +
              " | " +
              (c.similarity * 100).toFixed(0) +
              "% match]\n" +
              c.content
            );
          })
          .join("\n\n");
    }

    // Build conversation messages
    // content is a string for plain turns; an array of content blocks on the
    // tool legs (assistant text+tool_use, user tool_result).
    const messages: { role: string; content: unknown }[] = [];
    // The app sends the conversation with the new question already at the
    // end, and the question again on its own: it used to reach the AI twice.
    const prior = [...(history || [])];
    const last = prior[prior.length - 1];
    if (last && last.role === "user" && typeof last.content === "string" && last.content.trim() === String(question).trim()) prior.pop();
    for (const m of prior.slice(-10)) {
      if (m.role === "user" || m.role === "assistant") {
        messages.push({ role: m.role, content: m.content });
      }
    }
    messages.push({ role: "user", content: question });

    // ── Editing behavior addendum — only when the tool is mounted ──
    const editPromptAddendum = editTool
      // The athlete says what they want and the coach resolves it out of
      // sight (founder, 2026-11-29: a member who tells their coach in the gym
      // they do not want a movement trusts the coach to come up with the
      // answer; they are not asked to approve each substitute). Until then
      // the coach put a before-and-after card up for approval.
      ? "\n\nCHANGING THEIR PROGRAM (change_blocks): when the athlete tells you something about their program is wrong for them, YOU work out what it touches, decide the fix, and MAKE the change with change_blocks. It is saved at once. They do not approve it, pick the replacement, name a day or a block, or tap anything; they get an Undo under your message. You are their coach: come up with the answer.\n" +
        "- Questions about the workout get answers, not changes.\n" +
        "- HOW LONG: members think of a change as TODAY, THIS WEEK, THIS MONTH or FOREVER, and may say NEXT WEEK. These are the PROGRAM's weeks and months, not the calendar's: this week is their training week (see WHERE THEY ARE IN THE PROGRAM), next week is the training week after, this month is the rest of this program month. Turn whatever they say into one of the five and set scope. A date they give ('until Sunday', 'back on the 10th') is turned into weeks using TODAY'S DATE. If their words do not tell you, ask (just today, this week, this month, or for good?). You may also ask one thing you truly need to know to make the change. Do not ask them to choose or approve what replaces something: that is your decision.\n" +
        "- WHICH BLOCKS: change every block in BLOCKS YOU CAN CHANGE that the issue actually involves, across all the days listed, and ONLY those. Read each day in their program above and check that the block really contains what the issue is about before you list it. A change to their squatting does not rewrite a metcon. Never send a block back with its work unchanged.\n" +
        "- WEEKS NOT WRITTEN YET: with next_week, this_month or forever, also give request_to_keep, so those weeks are written from it for exactly that long. Write what THEY asked, in one short sentence, and nothing else: no replacements, no suggestions, no reasons of your own. What goes in its place is decided when each week is written. If no written block is involved (a request about next week when it is not written yet), call change_blocks with request_to_keep and no edits. Do not use propose_coach_note for a change to their training.\n" +
        "- YOU DECIDE, THE PROGRAM'S WRITER WRITES: for each block, say in change what must change and what should take its place, in a sentence or two, as you would tell another coach. Name the replacement when it matters; otherwise say what it has to do. You do NOT write sets, reps or loads: the same writer that wrote their program rewrites each block from your instruction, with the same rules, and change_blocks tells you what each block now holds. Up to " + MAX_EDITS_PER_CARD + " blocks in one change; if the issue touches more, change the nearest days and say the rest follow in your next message.\n" +
        "- Keep each block's purpose unless the athlete asks to change it: same intent, time domain and stimulus. Shrink primary work rather than delete it.\n" +
        "- AFTER the change, tell them in ONE or two plain sentences what is now different: which week and days, what replaced what (as change_blocks reports each block now holds, not as you planned it), and how long it lasts. Name the week ('the rest of Week 2') so they can see which week you took them to mean. Do not list sets, reps or loads, and do not ask them to confirm. If it is not what they wanted, they say so and you change it again; do not defend what you did.\n" +
        "- NEVER say a change is made unless change_blocks answered in this message that it was saved. If you did not call it, or it answered with an error, say plainly that nothing has changed yet.\n" +
        // One rule for every case where what they ask for goes against what is
        // on file (founder, 2026-12-01). It was two: one for the avoid list and
        // one for equipment, and none for a request they had saved earlier.
        "- WHEN THEY ASK FOR SOMETHING THEIR OWN FILE SAYS OTHERWISE ABOUT: when the member asks for something that their profile or one of their own saved requests says to avoid, or that needs equipment their profile says they don't have, say once, in one sentence, what is on file, then make the change they asked for. Do not refuse, do not ask them to justify it, and do not repeat it. Never put such a thing into a block on your own. If what is on file no longer applies, offer to update their profile.\n" +
        "- If they say they DON'T have something a block uses, ask whether that is just today or for good unless they said: for today, make the swap; for good, change every block that uses it and send the profile update (propose_profile_update, equipment_dont_have) in the same message.\n" +
        "- A fact about them that changes (days per week, session length, their goal, an injury, equipment) is still a propose_profile_update card they apply; it re-plans the weeks of this month that are not written yet. Never tell them a change must wait for the next cycle.\n" +
        `- ${AIR_BIKE_NAME_RULE}\n` +
        "- If the athlete keeps reversing recent changes, pause and help them decide what they actually want instead of changing it again."
      : "";

    // Chat → profile Apply (2026-10-24, the Mackenzie case): mounted in EVERY
    // signed-in chat, so a durable change stated in conversation can become
    // profile state with one tap instead of homework on the profile page.
    const profileCurrent: ProfileCurrent = {
      days_per_week: (athleteProfile?.days_per_week as number | null) ?? null,
      goal: (athleteProfile?.goal as string | null) ?? null,
      injuries_constraints: (athleteProfile?.injuries_constraints as string | null) ?? null,
      // Shown on the card as old → new (2026-11-23).
      session_length_minutes: (athleteProfile?.session_length_minutes as number | null) ?? null,
      equipment: (athleteProfile?.equipment as Record<string, unknown> | null) ?? null,
    };
    const profileTool = buildProposeProfileUpdateTool(profileCurrent);
    // "Tell your coach" notes (founder, 2026-11-12): the Coach is the second
    // front door — it drafts a note card; the athlete saves it.
    const noteTool = buildProposeCoachNoteTool();
    const [coachNotesBlock, recurring] = await Promise.all([
      buildCoachNotesBlock(supa, user.id, "coach", editPosition ? { programId: editPosition.programId, month: editPosition.month } : null).then((b) => b.text).catch(() => ""),
      loadCoachNotes(supa, user.id).then((ns) => recurringNotes(ns)).catch(() => []),
    ]);
    const coachNotesContext = (coachNotesBlock ? "\n\n" + coachNotesBlock : "") +
      (recurring.length > 0
        ? `\nRECURRING NOTE: ${recurring.map((r) => `"${r.text}" (${r.times} weeks)`).join("; ")} — a standing preference; offer once to make it part of their goal.`
        : "");

    // Prompt caching (2026-10-25): the system prompt is split into blocks so
    // Anthropic can cache the repeated prefix. One TURN spans multiple legs
    // (tool_use → continuation) and one CONVERSATION spans many turns, all
    // re-sending the same preamble — cached input reads bill at ~10% of list.
    // Block 1 = instructions stable across a conversation; Block 2 = the
    // athlete's context, stable within a conversation; Block 3 = RAG passages,
    // which change per question and must stay OUTSIDE the cached prefix.
    const systemShared =
          // Base prompt (persona + mode focus)
          (workoutContext || engineCoachingMode
            ? WORKOUT_COACHING_PROMPT
            : questionType === "methodology"
              ? ALL_SYSTEM_PROMPT
              : JOURNAL_SYSTEM_PROMPT
          ) +
          // Tier addendum — tells the coach who they're talking to and which
          // products are allowed to be mentioned per the guidance-moment rules.
          (userTier === "free_trial"
            ? `\n\nUSER TIER: Free trial (question ${totalCount + 1} of ${FREE_LIMIT}). The user is new — this is their first exposure to the coach. Be warm and make this answer land. Warmth does not mean upselling. The first question almost never needs a product mention — answer it well so the user feels what coaching from you is like. \nProducts available to mention (only per the guidance-moment rules): Year of the Engine, AI Programming, AI Nutrition, All Access.`
            : userTier === "coach_standalone"
            ? "\n\nUSER TIER: AI Coach subscriber (no program, no nutrition tracking). Answer as a pure coach.\nProducts available to mention (only per the guidance-moment rules): Year of the Engine, AI Programming, AI Nutrition, All Access."
            : userTier === "engine"
            ? "\n\nUSER TIER: Year of the Engine subscriber. Ground answers in their current framework and programming when relevant. They already have AI Nutrition bundled.\nProducts available to mention (only per the guidance-moment rules): AI Programming, All Access.\nSupplementary work: when they ask for help with training beyond Engine (a strength day, accessories, a session for something specific), help them fully — and suggest logging it with Add External (in the sidebar) so their coach and their Engine program's weekly adaptation can account for it. If they ask for a complete multi-week program, help generously once, then note that AI Programming is the product built for exactly that — one mention, no pushing.\nThis athlete has NO generated program: never speak of a 'next generated month' or a program rebuild as if they applied. A goal change for them is an Engine goal change — propose it as a profile update."
            : userTier === "ai_programming"
            ? "\n\nUSER TIER: AI Programming subscriber. Ground answers in their current program structure and training. They already have AI Nutrition bundled.\nProducts available to mention (only per the guidance-moment rules): Year of the Engine, All Access."
            : "\n\nUSER TIER: All Access subscriber. The user has everything — Engine, AI Programming, AI Nutrition, AI Coach.\nProducts available to mention: NONE. Mention no products under any circumstances."
          ) +
          // The sequencer is opt-in per athlete (athlete_profiles.engine_ai_sequencing).
          // Without this line the coach told every Engine athlete their days were
          // being chosen for them, true for 7 of 63 on 2026-11-21.
          (athleteProfile?.engine_program_version
            ? `\nAI SEQUENCING for this athlete: ${athleteProfile.engine_ai_sequencing === true ? "ON" : "OFF"}.`
            : "") +
          // How THIS athlete pays decides when their next month is built
          // (next-month-text.ts). "" when not known: the standing
          // instructions then give both rules.
          (programmingNextMonthLine ? `\n${programmingNextMonthLine}` : "") +
          // Verified product facts — every mode, meta included (product
          // questions overwhelmingly route meta). See the const's doc.
          PRODUCT_KNOWLEDGE +
          engineProgramCatalog;

    let profileOnFile = "";
    try {
      profileOnFile = buildProfileOnFileBlock(athleteProfile);
    } catch (err) {
      console.error("[chat] profile-on-file block failed:", err);
    }
    const systemAthlete =
          // Athlete profile — ALWAYS injected, meta included. It's ~200
          // tokens of insurance: when the router misroutes a real personal
          // question as meta, the answer still knows who the athlete is.
          // True meta questions just ignore it.
          buildAthleteContext(athleteProfile?.lifts, athleteProfile?.skills, athleteProfile?.conditioning, athleteProfile?.bodyweight, athleteProfile?.units, athleteProfile?.gender, athleteProfile?.age) +
          // The rest of the saved profile (2026-11-23): days, session length,
          // goal, injury note, avoid list, equipment, signup answers. In EVERY
          // chat — general, program day and Engine day all build this string.
          profileOnFile +
          // Engine program context — the full day-scoped dossier when the
          // request scopes to a day, else the user-level athlete card for
          // Engine-tier users (exactly one of these is ever non-empty).
          engineContext +
          engineAthleteCard +
          // AI Program context (if applicable)
          aiProgramContext +
          // The coach's current plan + adjustment rules (programming tiers)
          coachLetterContext +
          // Logged outside activities (Programming tiers): exact aggregates +
          // recent detail + benchmark trends.
          activityContext +
          // Linked competition history (Tier 4) — grounds performance/competition answers
          competitionContext +
          // Recent training history
          (recentTraining ? "\n\n" + recentTraining : "") +
          // User program workouts (non-Engine)
          (programContext ? "\n\n" + programContext : "") +
          // Workout coaching context (specific day)
          workoutContext +
          // Today's date, in every chat (founder, 2026-11-29: "the coach needs
          // a way to get the day and date any/every time as a reference"). It
          // used to appear only inside a member's recent training history, so
          // a member with nothing logged gave the coach no date at all.
          `\n\nTODAY'S DATE (the athlete's local date): ${localDateAnchor((profile?.timezone as string | null) || "UTC").todayLine}.` +
          // The blocks the coach may change + how it proposes changes
          editBlocksContext +
          editPromptAddendum +
          // The athlete's notes for their coach + the note-card behavior
          coachNotesContext +
          // Profile-update behavior — mounted in every signed-in chat
          PROFILE_UPDATE_PROMPT +
          COACH_NOTE_PROMPT +
          COACH_SCOPE;

    // Request body shared by every leg of the turn; `messages` grows when the
    // coach proposes an edit (tool_use → tool_result → continuation leg).
    // A cache breakpoint covers the whole prefix before it (tools included),
    // so legs and follow-up messages re-read the preamble at the cached rate.
    const claudeBody: Record<string, unknown> = {
      model: MODELS.sonnet,
      // The coach names blocks and says what must change; the program's
      // writer writes them (block-writer.ts), so the turn needs little room.
      max_tokens: editTool ? 4096 : 1536,
      temperature: 0.3,
      stream: true,
      tools: [...(editTool ? [editTool] : []), profileTool, noteTool],
      system: [
        { type: "text", text: systemShared, cache_control: { type: "ephemeral" } },
        { type: "text", text: systemAthlete, cache_control: { type: "ephemeral" } },
        // RAG passages vary per question — never inside the cached prefix.
        ...(context ? [{ type: "text", text: context }] : []),
      ],
      messages,
    };

    const ANTHROPIC_HEADERS = {
      "Content-Type": "application/json",
      "x-api-key": ANTHROPIC_API_KEY!,
      "anthropic-version": "2023-06-01",
    };
    const claudeResp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: ANTHROPIC_HEADERS,
      body: JSON.stringify(claudeBody),
    });

    if (!claudeResp.ok) {
      const err = await claudeResp.json();
      console.error("Claude API error:", err);
      return new Response(JSON.stringify({ error: "Failed to generate response" }), {
        status: 500,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    // Prepare sources for the initial SSE event
    const clientSources = sources.map((s) => ({
      title: s.title,
      author: s.author,
      source: s.source,
    }));

    const userId = user.id;

    // Stream SSE back to the client. One TURN may span multiple model LEGS:
    // when the coach proposes an edit (tool_use), we validate it server-side,
    // emit a `proposal` event to the client, answer the tool, and let the
    // model finish its message on a fresh streamed leg.
    const encoder = new TextEncoder();

    type LegBlock =
      | { type: "text"; text: string }
      | { type: "tool_use"; id: string; name: string; input: unknown; parse_failed: boolean };

    /** Read one streamed model response: forward text deltas to the client,
     *  accumulate content blocks (text + tool JSON) for the next leg. */
    const readLeg = async (resp: Response, controller: ReadableStreamDefaultController) => {
      const reader = resp.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let stopReason: string | null = null;
      let legInput = 0;
      let legOutput = 0;
      const raw: Array<{ kind: "text"; text: string } | { kind: "tool"; id: string; name: string; json: string }> = [];
      const byIndex = new Map<number, number>();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const data = line.slice(6).trim();
          if (data === "[DONE]") continue;
          try {
            const event = JSON.parse(data);
            if (event.type === "message_start" && event.message?.usage) {
              legInput = event.message.usage.input_tokens || 0;
            }
            if (event.type === "content_block_start" && typeof event.index === "number") {
              const cb = event.content_block;
              byIndex.set(event.index, raw.length);
              if (cb?.type === "tool_use") raw.push({ kind: "tool", id: cb.id, name: cb.name, json: "" });
              else raw.push({ kind: "text", text: "" });
            }
            if (event.type === "content_block_delta" && typeof event.index === "number") {
              const pos = byIndex.get(event.index);
              const blk = pos != null ? raw[pos] : undefined;
              if (event.delta?.type === "input_json_delta" && blk?.kind === "tool") {
                blk.json += event.delta.partial_json || "";
              } else if (event.delta?.text) {
                if (blk?.kind === "text") blk.text += event.delta.text;
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify({ type: "delta", text: event.delta.text })}\n\n`)
                );
              }
            }
            if (event.type === "message_delta") {
              if (event.usage) legOutput = event.usage.output_tokens || 0;
              if (event.delta?.stop_reason) stopReason = event.delta.stop_reason;
            }
          } catch {
            // Skip unparseable lines
          }
        }
      }
      const content: LegBlock[] = raw.map((b) => {
        if (b.kind === "text") return { type: "text", text: b.text };
        let input: unknown = {};
        let parse_failed = false;
        try {
          input = b.json ? JSON.parse(b.json) : {};
        } catch {
          parse_failed = true;
        }
        return { type: "tool_use", id: b.id, name: b.name, input, parse_failed };
      });
      return { stopReason, content, legInput, legOutput };
    };

    const stream = new ReadableStream({
      async start(controller) {
        // Send sources as the first event so the frontend has them ready
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ type: "sources", sources: clientSources })}\n\n`)
        );

        let fullAnswer = "";
        let inputTokens = 0;
        let outputTokens = 0;

        try {
          let resp = claudeResp;
          let invalidBounces = 0;
          // One block change and one profile-or-note card per message.
          let proposalsEmitted = 0;
          let changesMade = 0;
          const MAX_LEGS = 4;
          for (let leg = 1; leg <= MAX_LEGS; leg++) {
            const result = await readLeg(resp, controller);
            inputTokens += result.legInput;
            outputTokens += result.legOutput;
            const legText = result.content
              .filter((c): c is Extract<LegBlock, { type: "text" }> => c.type === "text")
              .map((c) => c.text)
              .join("");
            if (legText.trim()) fullAnswer += (fullAnswer ? "\n\n" : "") + legText;

            const toolUses = result.content
              .filter((c): c is Extract<LegBlock, { type: "tool_use" }> => c.type === "tool_use");
            // profileTool is always mounted, so tool handling runs in every
            // chat surface; block edits additionally need the day context.
            if (result.stopReason !== "tool_use" || toolUses.length === 0 || leg === MAX_LEGS) {
              break;
            }

            // Answer every tool call; at most ONE becomes a proposal card.
            const toolResults: Array<Record<string, unknown>> = [];
            for (const tu of toolUses) {
              const answer = (content: string, isError = false) =>
                toolResults.push({
                  type: "tool_result",
                  tool_use_id: tu.id,
                  content,
                  ...(isError ? { is_error: true } : {}),
                });
              // ── Note-for-the-coach card (any chat surface) ─────────────
              if (tu.name === "propose_coach_note" && !tu.parse_failed) {
                if (proposalsEmitted > 0) {
                  answer("One card per message — the athlete already has one. Wrap up in text.", true);
                  continue;
                }
                const nIn = tu.input as { text?: string; horizon?: string; rationale?: string };
                const text = (nIn.text ?? "").trim().slice(0, 200);
                if (!text) { answer("The note needs text.", true); continue; }
                const horizon = nIn.horizon === "until_removed" ? "until_removed" : "next_week";
                proposalsEmitted++;
                // Who reads it, for THIS athlete (note-readers.ts): the Engine
                // reads notes only with AI Sequencing on. Sent on the card too,
                // so the "Saved" line says the same thing the coach does.
                const readBy = noteReadBy({
                  hasProgramming: features.has("programming"),
                  hasEngine: hasEngineTier,
                  aiSequencing: athleteProfile?.engine_ai_sequencing === true,
                });
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify({
                    type: "note_proposal",
                    proposal_id: crypto.randomUUID(),
                    text,
                    horizon,
                    rationale: (nIn.rationale ?? "").slice(0, 200),
                    read_by: readBy,
                  })}\n\n`)
                );
                answer(
                  "The note card is on the athlete's screen with Save / Not now. Conclude in one or two sentences. " +
                  `If they save it, this is exactly who reads it and when — say this and promise nothing more: ${readBy}`,
                );
                continue;
              }

              // ── Profile-update proposal (any chat surface) ──────────────
              if (tu.name === "propose_profile_update" && !tu.parse_failed) {
                if (proposalsEmitted > 0) {
                  answer("One proposal card per message — the athlete already has one. Wrap up in text.", true);
                  continue;
                }
                const pInput = tu.input as ProfileProposal & { rationale?: string };
                const pProblems = validateProfileProposal(pInput);
                if (pProblems.length > 0) {
                  invalidBounces++;
                  answer(
                    invalidBounces > 1
                      ? `Still invalid: ${pProblems.join(" ")} Do NOT propose again this turn — explain in text instead.`
                      : `Proposal rejected: ${pProblems.join(" ")} Fix and re-propose, or explain instead.`,
                    true,
                  );
                  continue;
                }
                const pProposal: ProfileProposal = {
                  ...(pInput.days_per_week !== undefined ? { days_per_week: pInput.days_per_week } : {}),
                  ...(pInput.goal_append?.trim() ? { goal_append: pInput.goal_append.trim() } : {}),
                  ...(pInput.injuries_replace?.trim() ? { injuries_replace: pInput.injuries_replace.trim() } : {}),
                  ...(pInput.session_length_minutes !== undefined ? { session_length_minutes: pInput.session_length_minutes } : {}),
                  ...(cleanEquipmentKeys(pInput.equipment_have).length > 0 ? { equipment_have: cleanEquipmentKeys(pInput.equipment_have) } : {}),
                  ...(cleanEquipmentKeys(pInput.equipment_dont_have).length > 0 ? { equipment_dont_have: cleanEquipmentKeys(pInput.equipment_dont_have) } : {}),
                };
                // A dry run records no proposal; the card's content is sent as usual.
                const { data: pRow, error: pErr } = dryRun
                  ? { data: { id: "dry-run" }, error: null }
                  : await supa
                    .from("profile_update_proposals")
                    .insert({
                      user_id: userId,
                      request: question.slice(0, 2000),
                      rationale: pInput.rationale ?? "",
                      current: profileCurrent,
                      proposal: pProposal,
                    })
                    .select("id")
                    .single();
                if (pErr || !pRow) {
                  console.error("[chat] profile_update_proposals insert failed:", pErr?.message);
                  answer("Could not record the proposal — explain the change in text instead.", true);
                  continue;
                }
                proposalsEmitted++;
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify({
                    type: "profile_proposal",
                    proposal_id: pRow.id,
                    rationale: pInput.rationale ?? "",
                    current: profileCurrent,
                    proposal: pProposal,
                  })}\n\n`)
                );
                answer(
                  "The profile-update card is on the athlete's screen with Apply / Not now. Conclude in one or two " +
                  "sentences. Do NOT say 'next month' and do NOT mention a human or a rebuild: once applied, the card " +
                  "itself states exactly what changes and when (for AI Programming, unwritten weeks of this month are " +
                  "re-planned when the next week is written). Say only that it takes effect once they tap Apply.",
                );
                continue;
              }

              if (tu.name === CHANGE_BLOCKS_TOOL && tu.parse_failed) {
                // Most often the change ran out of room mid-way.
                answer("The change could not be read (it may have been too long), so NOTHING was changed. Change fewer blocks: the nearest days first, and tell the athlete the rest follow in your next message.", true);
                continue;
              }
              if (tu.name !== CHANGE_BLOCKS_TOOL || tu.parse_failed) {
                answer("Unrecognized or malformed tool call.", true);
                continue;
              }
              if (!editTool || !editContext) {
                answer("There are no written, untrained days to change right now. Say so plainly; do not send the athlete anywhere else.", true);
                continue;
              }
              if (changesMade > 0) {
                answer("One change per message — one was already saved. Wrap up in text.", true);
                continue;
              }
              const input = tu.input as { title?: string; scope?: string; request_to_keep?: string; standing_request?: string };
              const scope: EditScope = scopeOf(input.scope);
              const title = (input.title ?? "").trim().slice(0, 120);
              // What the athlete asked, kept for the weeks not written yet.
              // Today and this week keep nothing: they are only the written days.
              const horizon = keptAs(scope);
              const request = horizon ? (input.request_to_keep ?? input.standing_request ?? "").trim().slice(0, 200) : "";
              const listed = editsOf(tu.input);
              if (listed.length === 0 && !request) {
                answer("NOTHING was changed: no block was listed and there is no request_to_keep. Change the blocks the issue involves, or for next_week / this_month / forever give request_to_keep.", true);
                continue;
              }
              const problems = listed.length > 0 ? changeListProblems(listed, editDayBlocks) : [];
              if (problems.length > 0) {
                invalidBounces++;
                answer(
                  invalidBounces > 1
                    ? `Still invalid: ${problems.join(" ")} NOTHING was changed. Do NOT try again this turn — tell the athlete nothing has been changed yet.`
                    : `Rejected, NOTHING was changed: ${problems.join(" ")} Fix and call change_blocks again, or explain instead.`,
                  true,
                );
                continue;
              }
              const loadedAll = await Promise.all(listed.map((e) => loadOwnedBlock(supa, e.block_id as string, userId)));
              if (loadedAll.some((o) => !o)) {
                answer("One of those blocks no longer exists, so NOTHING was changed — do not change it.", true);
                continue;
              }
              const whereOf = (blockId: string) => {
                const ref = editDayBlocks.find((b) => b.id === blockId)!;
                return ref.week_num != null ? `Week ${ref.week_num} Day ${ref.day_num} ${ref.block_type}` : ref.block_type;
              };
              // ── The coach decided; the program's own writer writes ──────────
              // (founder, 2026-11-30: "we can't have multiple writers doing
              // different things"). Each block is rewritten by block-writer.ts
              // with the rules and the model the program was written with.
              // The calls run side by side; a quiet line keeps the stream
              // open while they do.
              const written: Array<{ block: BlockPrescription | null; purpose: string; note: string }> = [];
              if (listed.length > 0) {
                const keepOpen = setInterval(() => {
                  try { controller.enqueue(encoder.encode(": writing\n\n")); } catch { /* stream closed */ }
                }, 8000);
                try {
                  // What the writer is told about the member: their file,
                  // what they said in this conversation, and for how long.
                  const [ctx, memberFile] = await Promise.all([
                    loadBlockWriterContext(supa, userId, { programId: editPosition!.programId, month: editPosition!.month }, { readOnly: dryRun }),
                    buildMemberFile(supa, userId),
                  ]);
                  const memberWords = [...(history || []), { role: "user", content: question }]
                    .filter((m: { role?: string; content?: unknown }) => m?.role === "user" && typeof m.content === "string" && m.content.trim() !== "")
                    .map((m: { content: string }) => m.content.trim())
                    .filter((w: string, i: number, all: string[]) => all.indexOf(w) === i)
                    .slice(-6);
                  const period = PERIOD_WORDS[scope];
                  // The rest of each day, one line per block, so the writer
                  // does not repeat what another block already does.
                  const dayIds = [...new Set(loadedAll.map((o) => o!.programWorkoutId))];
                  const { data: dayRows } = await supa
                    .from("program_blocks_v2")
                    .select("id, program_workout_id, block_type, block_scheme, sort_order, program_movements_v2(movement, sort_order)")
                    .in("program_workout_id", dayIds)
                    .order("sort_order");
                  type DayRow = { id: string; program_workout_id: string; block_type: string; block_scheme: string | null; program_movements_v2: Array<{ movement: string; sort_order: number }> | null };
                  const restOf = (workoutId: string, blockId: string) => ((dayRows ?? []) as DayRow[])
                    .filter((b) => b.program_workout_id === workoutId && b.id !== blockId)
                    .map((b) => `${b.block_type}: ${[...(b.program_movements_v2 ?? [])].sort((x, y) => x.sort_order - y.sort_order).map((m) => m.movement).join(", ")}${b.block_scheme ? ` (${b.block_scheme})` : ""}`);
                  const writeOne = async (e: typeof listed[number], k: number) => {
                    const ref = editDayBlocks.find((b) => b.id === e.block_id)!;
                    // The stored purpose line is not part of the block's work.
                    const { stimulus_note: _purpose, ...original } = loadedAll[k]!.original as BlockPrescription & { stimulus_note?: string };
                    const input = {
                      payload: ctx.payload,
                      memberFile: memberFile.text,
                      memberWords,
                      period,
                      planDay: ctx.planDay(ref.week_num, ref.day_num),
                      weekNum: ref.week_num ?? null,
                      dayNum: ref.day_num ?? null,
                      original: original as BlockPrescription,
                      restOfDay: restOf(loadedAll[k]!.programWorkoutId, ref.id),
                      change: (e.change ?? "").trim(),
                      composed: ref.block_type === "metcon" ? ctx.composed(ref.week_num, ref.day_num) : null,
                    };
                    let out = await writeBlock(input);
                    // A malformed block goes back to the writer once, with what is wrong.
                    const formProblems = out.block ? validateBlockProposal(out.block) : [];
                    if (out.block && formProblems.length > 0) out = await writeBlock({ ...input, retryProblems: formProblems });
                    if (!out.block) return { block: null, purpose: "", note: out.error ?? "the writer returned no block" };
                    const still = validateBlockProposal(out.block);
                    if (still.length > 0) return { block: null, purpose: "", note: still.join(" ") };
                    // The block stays the kind of block it was.
                    return { block: { ...out.block, block_type: ref.block_type } as BlockPrescription, purpose: out.purpose, note: "" };
                  };
                  written.push(...await Promise.all(listed.map(writeOne)));
                } catch (err) {
                  console.error("[chat] block writer failed:", (err as Error).message);
                  for (const _e of listed) written.push({ block: null, purpose: "", note: (err as Error).message });
                } finally {
                  clearInterval(keepOpen);
                }
              }
              const unwritten = listed.filter((_e, k) => !written[k]?.block).map((e) => whereOf(e.block_id as string));
              for (const [k, w] of written.entries()) {
                if (!w.block) console.warn(`[chat] block writer gave no block for ${whereOf(listed[k].block_id as string)}: ${w.note}`);
              }
              // A block that came back with the work it already had is not a
              // change: it is left out (structure only; nothing chosen is judged).
              const keep = listed.map((_e, k) => !!written[k]?.block && !sameWork(loadedAll[k]!.original, written[k]!.block as BlockPrescription));
              const edits = listed
                .map((e, k) => ({ ...e, block: written[k]?.block ?? undefined, rationale: written[k]?.purpose ?? "" }))
                .filter((_e, k) => keep[k]);
              const loaded = loadedAll.filter((_o, k) => keep[k]);
              if (edits.length === 0 && !request) {
                answer(
                  unwritten.length === listed.length
                    ? "The program's writer could not rewrite those blocks, so NOTHING was changed. Tell the athlete nothing has changed yet and that they can ask again."
                    : "NOTHING was changed: every block you listed already has exactly that work. Read the days again and change only the blocks that contain what the athlete's issue is about, or tell them nothing needed changing.",
                  true,
                );
                continue;
              }
              // Saved as the program's writer wrote them: nothing rewrites a
              // block after it. One log row per block; each row keeps the
              // block as it was, which is what Undo puts back.
              const idOf = new Map<string, string>();
              if (dryRun) {
                for (const e of edits) idOf.set(e.block_id as string, `dry-run-${e.block_id}`);
              } else if (edits.length > 0) {
                const { data: logRows, error: logErr } = await supa
                  .from("ai_edit_log")
                  .insert(edits.map((e, k) => ({
                    user_id: userId,
                    block_id: e.block_id,
                    request: question.slice(0, 2000),
                    original: loaded[k]!.original,
                    // The purpose line the writer wrote for the rewritten
                    // block replaces the old one (block-edit.ts purposeAfterEdit).
                    proposal: { ...e.block, stimulus_note: (e.rationale ?? "").trim() || undefined },
                    outcome: null,
                  })))
                  .select("id, block_id");
                for (const r of ((logRows ?? []) as Array<{ id: string; block_id: string }>)) idOf.set(r.block_id, r.id);
                if (logErr || edits.some((e) => !idOf.has(e.block_id as string))) {
                  console.error("[chat] ai_edit_log insert failed:", logErr?.message);
                  answer("The change could not be recorded, so NOTHING was changed. Tell the athlete nothing has changed and that they can ask again.", true);
                  continue;
                }
              }
              const saved: typeof edits = [];
              const notSaved: string[] = [];
              for (const e of edits) {
                const blockId = e.block_id as string;
                // A dry run changes no block: it is counted as saved so the
                // coach is answered exactly as it would be.
                if (dryRun) { saved.push(e); continue; }
                try {
                  await applyBlockProposal(supa, blockId, { ...(e.block as BlockPrescription), stimulus_note: (e.rationale ?? "").trim() || undefined } as BlockPrescription);
                  await supa.from("ai_edit_log").update({ outcome: "accepted", resolved_at: new Date().toISOString() }).eq("id", idOf.get(blockId)!);
                  saved.push(e);
                } catch (err) {
                  console.error(`[chat] change_blocks save failed for ${blockId}:`, (err as Error).message);
                  await supa.from("ai_edit_log").update({ outcome: "refused", resolved_at: new Date().toISOString() }).eq("id", idOf.get(blockId)!);
                  notSaved.push(whereOf(blockId));
                }
              }
              if (edits.length > 0 && saved.length === 0) {
                answer("The change could not be saved, so NOTHING was changed. Tell the athlete nothing has changed and that they can ask again.", true);
                continue;
              }
              if (!dryRun) refreshChangedMetconsInBackground(
                supa, userId,
                saved.map((e) => ({ block_id: e.block_id as string, block: e.block as BlockPrescription })),
                "chat",
              );
              // The weeks not written yet: the athlete's request is kept for as
              // long as they meant, saved here and not on a card they have to
              // tap (founder, 2026-11-29).
              //  - next week: read once, by the next week that is written. If
              //    next week is ALREADY written there is nothing to keep (the
              //    request would land on the week after), so it is not saved.
              //  - this month: tied to this program and month; read only
              //    while a week of this month is written.
              //  - forever: until removed.
              const nextWeek = editPosition?.trainingWeek != null ? editPosition.trainingWeek + 1 : null;
              const nextWeekIsWritten = nextWeek != null && (editPosition?.writtenWeeks ?? []).includes(nextWeek);
              const keepIt = !!request && !(horizon === "next_week" && nextWeekIsWritten);
              let noteId: string | null = null;
              let noteErrText = "";
              if (keepIt && horizon && dryRun) noteId = "dry-run";
              if (keepIt && horizon && !dryRun) {
                const { data: noteRow, error: noteErr } = await supa
                  .from("coach_notes")
                  .insert({
                    user_id: userId,
                    text: request,
                    horizon,
                    program_id: horizon === "this_month" ? (editPosition?.programId ?? null) : null,
                    ...(horizon === "this_month" ? { month_number: editPosition?.month ?? null } : {}),
                    week_num: null,
                    source: "coach",
                    // A month's last week is written within 21 days of the
                    // build, so a this-month request has nothing left to do
                    // after that. The 35-day end is a backstop for readers
                    // that do not know about months.
                    expires_at: horizon === "next_week"
                      ? new Date(Date.now() + NOTE_TTL_DAYS * 864e5).toISOString()
                      : horizon === "this_month" ? new Date(Date.now() + 35 * 864e5).toISOString() : null,
                  })
                  .select("id")
                  .single();
                if (noteErr) { console.error("[chat] kept request insert failed:", noteErr.message); noteErrText = noteErr.message; }
                noteId = (noteRow as { id?: string } | null)?.id ?? null;
              }
              if (saved.length === 0 && !noteId) {
                answer(
                  horizon === "next_week" && nextWeekIsWritten
                    ? `NOTHING was changed: Week ${nextWeek} is already written, so a request for next week changes its blocks. List the blocks of Week ${nextWeek} that the request involves in edits.`
                    : `NOTHING was changed or saved${noteErrText ? " (the request could not be saved)" : ""}. Tell the athlete nothing has changed and that they can ask again.`,
                  true,
                );
                continue;
              }
              changesMade++;
              const items = saved.map((e) => {
                const ref = editDayBlocks.find((b) => b.id === e.block_id)!;
                return {
                  ai_edit_log_id: idOf.get(ref.id)!,
                  block_id: ref.id,
                  block_type: e.block!.block_type,
                  week_num: ref.week_num ?? null,
                  day_num: ref.day_num ?? null,
                };
              });
              // The receipt: what changed and what was kept, with Undo. A copy
              // of the app loaded before this release ignores the event and
              // shows the coach's sentence alone; the change is saved either way.
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ type: "change_applied", title, scope, items, note_id: noteId, kept: noteId ? horizon : null })}\n\n`)
              );
              // A dry run sends back everything a real change would have
              // saved: what the coach asked for in each block, the block
              // before and after, and the request it would have kept.
              if (dryRun) {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({
                  type: "dry_run_change",
                  scope,
                  title,
                  request_to_keep: request || null,
                  would_keep: noteId ? horizon : null,
                  listed: listed.map((e, k) => ({
                    where: whereOf(e.block_id as string),
                    block_id: e.block_id,
                    change: (e.change ?? "").trim(),
                    outcome: !written[k]?.block ? `not written: ${written[k]?.note ?? ""}` : keep[k] ? "would be saved" : "left alone (same work)",
                    purpose: written[k]?.purpose ?? "",
                    before: loadedAll[k]!.original,
                    after: written[k]?.block ?? null,
                  })),
                })}\n\n`));
              }
              const dropped = listed.length - edits.length - unwritten.length;
              const keptLine = !horizon
                ? ""
                : noteId
                  ? ` Weeks not written yet: the request is saved ("${request}") ${horizon === "next_week" ? `for Week ${nextWeek ?? "next"} only` : horizon === "this_month" ? `for the rest of Month ${editPosition?.month ?? ""}, and stops when the next month is built` : "until they remove it"}.`
                  : horizon === "next_week" && nextWeekIsWritten
                    ? ` Week ${nextWeek} is already written, so nothing was saved for later: only the blocks listed changed.`
                    : " Weeks not written yet: NOT saved (no request_to_keep was given, or it could not be saved). Do not say later weeks will follow it.";
              answer(
                "SAVED." +
                (saved.length ? ` Changed: ${saved.map((e) => whereOf(e.block_id as string)).join("; ")}.` : " No written block was changed.") +
                // The program's writer chose the details: say what each block now holds, so the coach reports that and not its own plan.
                (saved.length ? ` As rewritten by the program's writer — ${saved.map((e) => `${whereOf(e.block_id as string)}: ${(e.block?.movements ?? []).map((m) => m.movement).join(", ")}`).join("; ")}.` : "") +
                (unwritten.length ? ` NOT changed (the writer could not rewrite): ${unwritten.join("; ")}.` : "") +
                (notSaved.length ? ` NOT changed (could not be saved): ${notSaved.join("; ")}.` : "") +
                (dropped > 0 ? ` ${dropped} block${dropped === 1 ? "" : "s"} you listed already had that work and ${dropped === 1 ? "was" : "were"} left alone: do not say ${dropped === 1 ? "it" : "they"} changed.` : "") +
                keptLine +
                " The writer rewrote these blocks from the plan, so loads and details can differ from any earlier version: NEVER say a block is 'as it was', 'restored' or 'as originally written'; say what it holds now." +
                " Tell the athlete in one or two plain sentences what is now different and for how long, exactly as listed here, naming the week. An Undo is under your message. Do not ask them to confirm or tap anything, and do not list sets, reps or loads.",
              );
            }

            // Continue the turn: assistant leg (text + tool_use) + tool results.
            messages.push({
              role: "assistant",
              content: result.content
                .filter((c) => c.type === "tool_use" || (c.type === "text" && c.text.trim().length > 0))
                .map((c) =>
                  c.type === "text"
                    ? { type: "text", text: c.text }
                    : { type: "tool_use", id: c.id, name: c.name, input: c.input }
                ),
            });
            messages.push({ role: "user", content: toolResults });
            claudeBody.messages = messages;
            resp = await fetch("https://api.anthropic.com/v1/messages", {
              method: "POST",
              headers: ANTHROPIC_HEADERS,
              body: JSON.stringify(claudeBody),
            });
            if (!resp.ok) {
              const errBody = await resp.text().catch(() => "");
              console.error(`[chat] continuation leg ${leg + 1} failed: ${resp.status} ${errBody.slice(0, 300)}`);
              break;
            }
          }

          // Persist message to database (a dry run saves nothing)
          const { data: msgRow } = dryRun ? { data: null } : await supa
            .from("chat_messages")
            .insert({
              user_id: userId,
              question,
              answer: fullAnswer,
              sources: clientSources,
              input_tokens: inputTokens,
              output_tokens: outputTokens,
              context_type: contextType,
              context_id: contextId,
              context_day: contextDay,
            })
            .select("id")
            .single();

          if (!dryRun) await supa.rpc("increment_usage", {
            p_user_id: userId,
            p_input_tokens: inputTokens,
            p_output_tokens: outputTokens,
          });

          // Store the quick-action chip answer so re-taps serve instantly/free.
          // engine_program_day column holds SEQUENCE positions post-migration.
          if (cacheKey && fullAnswer && !dryRun) {
            await supa.from("engine_coach_cache").upsert({
              user_id: userId,
              engine_program_day: engineSeq,
              modality: cacheModality,
              units: cacheUnits,
              question_key: cacheKey,
              answer: fullAnswer,
            }, { onConflict: "user_id,engine_program_day,modality,units,question_key" })
              .then(() => {}, (e) => console.error("[chat] coach cache upsert failed:", e));
          }

          // Send final event with message_id and usage
          const usagePayload = isFreeTier
            ? { tier: "free", total_questions: totalCount + 1, free_limit: FREE_LIMIT }
            : { tier: "paid", daily_questions: dailyCount + 1, daily_limit: DAILY_LIMIT };

          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                type: "done",
                message_id: msgRow?.id,
                usage: {
                  input_tokens: inputTokens,
                  output_tokens: outputTokens,
                  ...usagePayload,
                },
              })}\n\n`
            )
          );
        } catch (err) {
          console.error("Stream processing error:", err);
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ type: "error", error: "Stream interrupted" })}\n\n`)
          );
        }

        controller.close();
      },
    });

    return new Response(stream, {
      headers: {
        ...cors,
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
      },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }
});
