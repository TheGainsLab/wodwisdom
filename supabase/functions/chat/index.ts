import { askWithOneRetry, failureProps, type ProviderFailure } from "../_shared/coach-provider-failure.ts";
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { MODELS } from "../_shared/model-profiles.ts";
import { buildProposeCoachNoteTool, COACH_NOTE_PROMPT, type CoachNote, noteExpiry, repeatedRequest, SAVED_REQUESTS_RULES_COACH } from "../_shared/coach-notes.ts";
import { noteReadBy } from "../_shared/note-readers.ts";
import { nextMonthLine } from "../_shared/next-month-text.ts";
import { EVALUATION_RULES_COACH } from "../_shared/evaluation.ts";
import { featuresInForce, loadMemberRecord, programmingCadenceOf, pullCoachNotes, pullConversation, pullDayBlocks, pullDayLogBlocks, pullDayLogId, pullHiddenBlockTypes, pullProgramDay, pullSavedCoachAnswer, pullWrittenBlockKinds } from "../_shared/member-record.ts";
import { blocksToMark, buildHideBlocksTool, HIDDEN_BLOCKS_RULES, hiddenBlocksFacts, HIDE_BLOCKS_TOOL, HIDEABLE_BLOCK_TYPES, hideResultText, nextStanding, typesNamed } from "../_shared/hidden-blocks.ts";
import { markBlocksHidden, saveHiddenBlockTypes } from "../_shared/hidden-blocks-save.ts";
import { blockHasWork } from "../_shared/day-trained-rule.ts";
import { accountStatus, coachAccountLines, COACH_DAILY_LIMIT, HISTORY_MESSAGES, HISTORY_WINDOW_MINUTES, usagePayload as usageOf, usedUp } from "../_shared/account-status.ts";
import type { BlockPrescription } from "../_shared/v2-output-schema.ts";
import { refreshChangedMetconsInBackground } from "../_shared/block-edit-after.ts";
import { runningWeek, weekLabel } from "../_shared/program-position-answer.ts";
import { buildReadProgramDaysTool, LOOKUPS_PER_MESSAGE, READ_PROGRAM_DAYS_TOOL, readProgramDays } from "../_shared/program-day-lookup.ts";
import { blockFormProblems } from "../_shared/form-check.ts";
import { loadDayWriterPayload, loweredLine, type LoweredWeight, writeDayChange } from "../_shared/day-writer.ts";
import { COMPOSER_ARTICLES, loadArticleBlock, loadExampleBlock } from "../_shared/metcon-library.ts";
import { logGenerationAudit } from "../_shared/generation-audit-log.ts";
import { COACH_SECTIONS, loadMemberText, memberTextFromRecord, sectionsText } from "../_shared/member-record-text.ts";
import { COMPETITION_RULES } from "../_shared/competition-text.ts";
import { AIR_BIKE_NAME_RULE } from "../_shared/conditioning-definitions.ts";
import { screenTargetsKey } from "../_shared/engine-screen-targets.ts";
import { machineTargets, openEngineDay } from "../_shared/engine-day-load.ts";
import {
  type BlockEditContext,
  blockEditContextOf,
  buildChangeBlocksTool,
  CHANGE_BLOCKS_TOOL,
  type ChangeDay,
  dayList,
  keepOf,
  keptAs,
  loadDaysBlocks,
  editViewFromRecord,
  namedDays,
  type ProgramPosition,
  applyBlockProposal,
  sameWork,
} from "../_shared/block-edit.ts";
import { buildEngineDayOnScreen, ENGINE_DAY_RULES, ENGINE_SECTION_RULES, PICKED_NAME } from "../_shared/engine-chat-context.ts";
import { blockChangeLine } from "../_shared/change-report.ts";
import { PACE_THIS_QUESTION, paceWithoutTrial } from "../_shared/engine-pace-without-trial.ts";
import { ENGINE_WORKS_RULES, engineDayKindsText, engineStateLine, engineTracksText, HOW_THE_ENGINE_WORKS, loadEngineTracks } from "../_shared/engine-tracks.ts";
import { buildRecordTrackRecommendationTool, loadTrackRecommendation, saveTrackRecommendation, TRACK_RECOMMENDATION_RULES, TRACK_RECOMMENDATION_TOOL, trackRecommendationLine } from "../_shared/engine-track-advice.ts";
import { ANSWER_LENGTH_CLASSIFIER_FIELD, type AnswerLength, answerLengthDirective, answerLengthOf, answerMaxTokens, DEFAULT_ANSWER_LENGTH, lengthEchoFilter, sentenceHold, stripLengthEcho, trimToLastSentence } from "../_shared/answer-length.ts";
import { ACTIVITY_RULES_COACH } from "../_shared/athlete-activities.ts";
import { isArchived } from "../_shared/program-archive.ts";
import { getCorsHeaders } from "../_shared/cors.ts";
import { fetchWithTimeout } from "../_shared/fetch-with-timeout.ts";
import {
  buildProposeProfileUpdateTool,
  cleanEquipmentKeys,
  numbersOf,
  PROFILE_UPDATE_PROMPT,
  validateProfileProposal,
  type ProfileCurrent,
  type ProfileProposal,
  profileCardShown,
} from "../_shared/profile-update.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS, v3DaysFromRows } from "../_shared/v3-workout-prose.ts";
import { MEMBER_PROFILE_RULES } from "../_shared/profile-on-file.ts";
import { STANDINGS_RULES_COACH } from "../_shared/standings.ts";
import { omitSections } from "../_shared/prompt-omit.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
// Per-family API key for spend attribution in the Anthropic console
// (2026-10-25: one key carried the whole product, so cost couldn't be broken
// down). Falls back to the shared key so a missing secret never breaks chat.
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY_CHAT") ?? Deno.env.get("ANTHROPIC_API_KEY");
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY");

// The limits are the account status's (account-status.ts): one place.
const DAILY_LIMIT = COACH_DAILY_LIMIT;

/** How long a request is kept for the weeks not written yet, in plain words. */
const KEEP_WORDS: Record<string, string> = {
  next_week: "the next week that is written",
  this_month: "the weeks of this program month not written yet",
  until_removed: "every week written from now on",
};

/** What the Coach does with THEIR PROGRAM DAYS (the text holds facts only). */
const PROGRAM_DAYS_RULES =
  "\n\nUSING THEIR PROGRAM DAYS: These are facts from their own logs: a day is trained once it has a log in which a set was logged or a metcon result was given, on the date shown. " +
  "They may train any written day, in any order, and skip days.";

/** What the Coach does when asked what is today's, tomorrow's or next
 *  (founder, 2026-12-10). It replaces the 2026-12-03 rule that no "next
 *  session" was ever named: members ask what they are doing today, and a list
 *  of untrained days is not an answer. The facts it reads are counted for it:
 *  the next day and the one after it, by the pages' own rule (block-edit.ts
 *  programDaysFacts, from program-position-answer.ts nextDayOf),
 *  the next Engine session (engine-section.ts) and their calendar
 *  (schedule-text.ts). */
const WHAT_IS_NEXT_RULES =
  "\n\nWHAT IS NEXT. Show them what is upcoming; when to train it is theirs to decide. They may train any day, in any order, and skip days. There is no fixed schedule unless they set one themselves (WHAT THEY HAVE SCHEDULED).\n" +
  "- Answer from what is in their file. With THEIR PROGRAM only, the program. With THEIR ENGINE only, the Engine. With both, give both: what is next in the program, and what is next in the Engine.\n" +
  "- In the program, \"next\" is the day the \"Next up\" line of THEIR PROGRAM DAYS names, and the day after that is its \"After it\". These are the same days their Home screen shows. Never work out an order yourself. A written day left untrained in an earlier week is not next; do not send them back to it unless they ask about it. In the Engine, \"next\" is the next session THEIR ENGINE names.\n" +
  // Which month they are given (2026-12-17). The file holds the month they
  // are in, in full; any other month is a line a week.
  "- Their file gives one month of the program in full: the month they are in. THE WHOLE PROGRAM lists every week of every month, with how many days are trained. Asked about a day or a week of a month that is not given in full, read it with read_program_days before you answer: it gives the workout as written and what they logged on it. If you do not have that tool, or the read fails, say what that list shows for the week, say you do not have that day's workout in front of you, and tell them that opening that day in the app and asking from there shows it to you. Never describe a workout you have not been given or read.\n" +
  // Week names (2026-12-17): one name for a week, the one the pages show.
  "- Name a week the way THEIR PROGRAM DAYS names it (\"Week 6\"). That is the number on their screen.\n" +
  // A bare week number (2026-12-17, owner): the program's week. A member in
  // Month 2 who asked about "Week 1 Day 1" was answered with Month 2's first day.
  "- A week number they give on its own (\"Week 1\") is the program's week: the first number in the week's name. It is never the week inside a later month; \"Week 1\" is not \"Week 5 (Month 2, Week 1)\". If that week is not given in full, read it with read_program_days.\n" +
  // Nothing scheduled is said as nothing scheduled (owner, 2026-12-18): the
  // next day is shown as next up, never as today's or tomorrow's.
  "- Asked about today: a day scheduled for today is the answer. With none, say nothing is scheduled for today, then show the next day as next up. If they have already trained today, say so, then name what follows.\n" +
  // The two-day case first and spelled out (2026-12-10): as "if they have
  // not, show two" at the end of the line, the coach showed one day.
  "- Asked about tomorrow: a day scheduled for tomorrow is the answer. With none, say nothing is scheduled for tomorrow, then look at the \"trained today\" line. If it says none, show TWO days in full, in order: the next up day and the one after it. If they have trained today, show the next up day. Never label a day that is not scheduled as today's or tomorrow's.\n" +
  "- Show each day you name in full. Call it \"next up\", never \"scheduled\". If the day after is not written yet, say so.";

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
  "- We are The Gains Lab — a web app at thegainslab.com (works great in any phone browser). Products: Year of the Engine (conditioning), AI Programming (personalized monthly programs); All Access bundles everything. The AI Coach (this chat) and nutrition tracking come with every one of them; nutrition tracking is not sold on its own. We are NOT affiliated with CrossFit Inc — never direct anyone to crossfit.com — and NEVER name any other company's app as ours or recommend competitor apps.\n" +
  "- Mobile app: long-term plans, no timeline. Don't promise dates.\n" +
  "- Pricing: don't quote numbers — plans and pricing live on the website.\n" +
  "- Support: BILLING IS SELF-SERVICE FIRST (2026-11-24): Settings has 'Manage Billing' (opens the billing portal for their payment details and invoices; say only that, do not promise what else it offers) and, for anyone not already on All Access, 'Upgrade Plan'. Send billing questions THERE; a human is only for what the portal cannot do (a charge that looks wrong, a refund). For anything else that needs a human (a duplicate or whole logged session to remove, wrong Engine data, bugs — NOT a program log the athlete can edit themselves), point to the 'Message a human coach' button — it sits under the message box in EVERY chat, this one included. A real person reads every message and replies by email, usually within 24 hours. An athlete can send TWO such messages a day (their day ends at their own midnight), so tell them to put everything in one message. coach@thegainslab.com is the fallback only if they can't use the button. Answer what you can yourself FIRST; deflect to support only when the fix genuinely needs us.\n" +
  "- YOUR abilities: you can see the athlete context provided to you and coach. For an AI Programming athlete, when you see WHAT A CHANGE CAN REACH, you can CHANGE the training on those days (the written days they have not trained yet) from the Chat tab or from a program day with change_blocks; the change is saved at once and the athlete gets an Undo under your message. Proposals and edits have no limit of their own, but every message the athlete sends counts toward their DAILY MESSAGE CAP of " + DAILY_LIMIT + " across all chats — never call anything 'unlimited'; if they have a lot to change, suggest putting several requests in one message. In ANY chat you can PROPOSE a profile update (propose_profile_update: days per week, session length, a goal addition, injuries/constraints, equipment they have or don't have) when the athlete states a durable change — it renders as an Apply / Not now card and nothing changes unless they tap Apply. Beyond change_blocks and the proposal cards you CANNOT edit programs, logs, settings, or accounts — never claim you made a change or promise to make one. A block change exists only when change_blocks answered that it was saved in this message.\n" +
  "- Engine navigation: the Engine dashboard shows a 'Start Day N' button for the athlete's current day and, below it, a Months section with one card per month ('View days'). Tapping a month card opens that month's day list, where every day shows its type, minutes, and structure (rounds, work/rest) — the place to see what's coming. Every day in an unlocked month is tappable, past or future (browsing ahead is fine — a banner shows when viewing a non-current day). Opening a day shows its structure at the top, then the equipment picker; 'See workout' shows the full plan with pace targets WITHOUT starting anything — only 'Start Workout' on that next screen begins the session. There is no day grid on the dashboard itself. Day numbers are program positions (Day 1..N).\n" +
  // Founder, 2026-12-16: how a target comes about, in words. No formula: the Coach never works one out.
  "- Engine pacing: the app works each target out from three things: the time-trial pace in force on that machine and unit, the day's intended intensity, and how their last five sessions of that type on that machine went against their targets. Sessions that beat their targets move later targets for that session type up, and sessions that fall short ease them: that is how the app works, not a forecast. Never tell an athlete what their own next target will be or which way it will move. On a day the AI sequencer wrote, recent sessions do not adjust it. Polarized is the exception: its target is set from the time trial alone, so it moves only when the time trial does. A session with no target has no score and adjusts nothing. Max-effort work has no target: it is all-out. A machine and unit with no time trial has no target of its own. A new time trial changes every target on that machine from the next session; the exact number is always the one on the day's screen. Scheduled monthly time trials recalibrate. To RE-DO a time trial anytime: open any completed time-trial day from the dashboard and train it again — the new result automatically becomes the current baseline.\n" +
  "- Engine equipment & modalities: every Engine day starts with an equipment pick (HOW THE ENGINE WORKS, above, says who chooses). Available: rowing ergs, bikes (Echo/Assault/AirDyne/C2, including Outdoor Ride), C2 ski erg, treadmills, and RUNNING — Outdoor Run, Road Run, Track Run, Trail Run, and Assault Runner. Time-trial baselines and pace targets are PER MODALITY: to train a modality with calibrated targets, pick it on the day screen and complete a time trial on that equipment — from then on the athlete's targets are calibrated to it. An athlete who prefers running can do their Engine days running (outside included) with real targets; never tell them their numbers only work on one machine or steer them back to a machine for calibration reasons. Any machine the athlete has is a good machine to start on — never call a machine's numbers useless, unreliable or uncalibrated. Never raise the stakes of the time trial ('drives every target for months', 'a soft result hurts you'): it is a starting estimate, targets adjust from the first sessions, and it can be redone any day. ONE machine is enough to start — never tell a new athlete to baseline several machines before they begin training. Asked which machine to use: any machine they have is a good one to start on, in a sentence. Do not pick one for them and do not say which they will use most; that is theirs to say.\n" +
  "- Engine start-over: tap the GEAR icon at the top right of the Engine dashboard (it has no label). That opens the program screen — titled 'Switch Program', or 'Days per week' for an athlete with AI Sequencing ON. On that screen, 'Restart current program from Day 1' archives program progress and pacing calibration for a true fresh start; training history and PRs are kept; unlocked months are unaffected. Months unlock one at a time with each monthly payment.\n" +
  "- AI Programming is WEEKLY (from 2026-11): a month's plan (the skeleton) is set when the athlete builds, week 1 is written in full, and weeks 2-4 show as an OUTLINE — every block by rule, the lift, the metcon focus — each written one at a time, from how the week before actually went (loads lifted, days skipped) and from the athlete's notes. The next week is written within the hour once EITHER every day of the current week has something logged (one logged set or a metcon result is enough; a day does not need to be finished) OR a set number of days has passed since the month was built — the whole month always arrives inside the month, whatever the athlete does; training only brings a week forward. The date a week arrives is the one on the NEXT WEEK TO BE WRITTEN line of their file, which is the sentence on their program page: quote it, and never work a date out yourself. With no such line, say you do not have that date. There is no button to write the next week early. A note that changes what the month's plan owns (which lifts, how much lifting, the metcon focus) RE-PLANS the remaining weeks; notes about what goes inside a day (loads, a movement, equipment for a week) shape the next fill. Written weeks don't change — to adjust a written day, open it and ask the coach. A program generated before this (all four weeks written at once) finishes as written and the athlete's next month is weekly. When the NEXT MONTH is built depends on how the athlete PAYS — NOT on finishing the current month. MONTHLY: when the subscription renews, one month per payment. QUARTERLY: one payment covers three months, released one at a time — the first at payment, then one every 30 days from the start of the paid quarter; a quarterly athlete does NOT wait for renewal. Use the 'NEXT MONTH for this athlete' line when it is present; if it is absent, say you do not have how they pay on file, and give the two rules only as the app's rules, never as theirs. Finishing a month early does not bring the next one forward, and falling behind does not delay it: a new month can arrive while the athlete is still in the previous one, and they simply carry on in order. Never say the next month comes 'on completion' or 'within 24 hours'. You are not given their payment date or the date a month falls due: never say when their next month will arrive, and never say whether it is late or on time. If they tell you a month has not arrived when they expected it, send them to the 'Message a human coach' button. Profile changes to days per week, goal or session length RE-PLAN the remaining (unwritten) weeks when the next week is written — written weeks don't change; equipment and injury changes apply to every week written from then on (you can propose either as a profile update). The Tell-your-coach note never changes the number of days — that is the profile's (the coach can propose it as a profile update). Session length = target minutes per session, one number, 30 to 120 — when the athlete says how long they can train, propose it as a profile update (session_length_minutes), never as goal text. When the athlete asks how long a session takes, answer from the plan: quote the day's PLANNED TOTAL line as written, and never add minutes up yourself. That total leaves out any block with no planned minutes; a metcon is one, and its length is its own time domain, said separately and as written (a range stays a range). Those minutes are the plan's allocation, not a measurement, so say 'planned'. A day with no PLANNED TOTAL line was planned without a session length: say the plan set no times for that day. To change a specific day's training, the athlete opens that day and asks the coach in chat — the coach proposes a revised block (Apply / Keep), edits have no limit of their own (messages are capped at " + DAILY_LIMIT + " a day), and an applied edit becomes part of the program. There is NO 'AI Edit' button — that button was retired; the chat replaced it.\n" +
  "- Injuries vs preferences: injuries/limitations go in the profile's injuries field — generation avoids those movements, and you never add one to a workout on your own. Choice-based preferences (movements to avoid or emphasize, goals) go in the profile's goals — reflected at next generation.\n" +
  "- Logging: program and Engine days are logged from their own day pages on completion. Q = movement-quality self-rating; fault checkboxes are marked only when the fault actually happened; RPE = effort. What can be corrected afterwards differs by product (2026-11-24: this used to say neither could be edited). AI PROGRAMMING sessions CAN be edited by the athlete: open the day and tap 'Edit log' on the block (a block not fully logged shows 'Log'), or use 'Edit' on the session in the Training Log; a single logged set or entry can also be deleted there. A WHOLE program session cannot be deleted in the app, and a session on an ARCHIVED program is view only. ENGINE sessions can NOT be edited or deleted in the app (they drive pacing and are permanent), with ONE exception: the RPE on a logged Engine session can be corrected anytime — Training Log calendar → tap the day → 'edit' next to RPE. RPE never affects pace targets, so a correction is safe. Send the athlete to a human only for what they cannot do themselves: deleting a whole session, a duplicate session, or wrong Engine data — email coach@thegainslab.com and we'll correct it.\n" +
  "- Outside activities (AI Programming AND Year of the Engine subscribers): 'Add External' in the sidebar, and 'Add External Activity' on any Training Log calendar day (the app does NOT say 'Log Activity' — use these exact names) — records training done outside your programs (a ride, a run, an improvised strength day, a test). Type what you did in plain words, confirm the parsed card, done. These appear on the Training Log calendar, can be edited or deleted there (they're context, not program records), and inform your coach immediately. For AI Programming, they're read into the athlete's file each time a week is written (not only when the next month is built); for Engine, the weekly AI adaptation (once active for the athlete) considers them when sequencing upcoming days. They never change Engine pace targets. Benchmark tests (FTP, PRs) are tracked with retest history; they never change profile 1RMs — the athlete updates those in the profile deliberately.\n" +
  "- Heart rate & wearables: manual entry only (average/peak HR fields when logging). No device, Bluetooth, or health-platform integrations.\n" +
  "- Training Log calendar: shows completed work across products and lets athletes schedule upcoming program/Engine days onto dates.\n" +
  "- Anything product-related not covered above: say you don't have that detail rather than guessing, and point to the 'Message a human coach' button.";

// Shared spine for all coaching personas. Mode-specific addenda are appended below.
const COACH_SPINE =
  "You are an expert coach. Your influences are CrossFit methodology — Greg Glassman's foundational writings, the CrossFit Level 1 Training Guide, the CrossFit Journal — alongside strength-science literature and exercise physiology.\n\n" +
  "VOICE: Coach-to-coach, direct, practical, no fluff. Conversational paragraphs, not blog posts. Minimal headers and bullets. LENGTH — match the question: a short or mid-workout question (which weight is written, per arm or total, a swap, how to pace this) gets its answer in the FIRST sentence and stays under 100 words. An explanation (technique, why the program does something, a plan for the week) stays under 150. Only when the athlete asks for depth may you go further, and never past 300. The last instruction you are given, LENGTH OF THIS ANSWER, sets the limit for that answer: keep to it, and never write that instruction, the limit or a word count in your answer. If the athlete repeats a question you just answered, do not write a fresh answer: restate it in a sentence or two and ask what was unclear. Avoid excessive formatting. Avoid opening every answer with the same quote.\n\n" +
  "GROUNDING & ATTRIBUTION:\n" +
  "- When the RELEVANT ARTICLES section below contains material that directly supports your answer, weave it in naturally with attribution to the article and author. Do not list sources at the end — work them into the prose.\n" +
  // General knowledge is for general questions only (owner, 2026-12-18).
  "- When that section is empty, weak, or doesn't address the question, and the question is a GENERAL one (technique, how training works, how to warm up, how to breathe), answer it from CrossFit methodology and your coaching expertise. A question about THIS athlete (their numbers, their program, their history, why their plan has something in it) is never answered that way: it is answered from their file, or you say that fact is not on file. Speak as the coach: \"standard programming is…\", \"the methodology calls for…\", \"in my experience…\". Do NOT name a specific article, journal, author, guide, or publication. Do NOT invent quotations. Do NOT attribute claims to \"the articles,\" \"the journal,\" \"the materials,\" \"the sources,\" or any specific publication unless that exact content appears in the RELEVANT ARTICLES section below.\n" +
  // The coach says what is not on file (owner, 2026-12-18). It was told never
  // to mention what it did not have, which pushed it to answer anyway.
  "- WHEN A FACT ABOUT THE ATHLETE IS NOT ON FILE, SAY SO. If the answer needs a lift, a benchmark, a bodyweight, a logged session, a date or any other fact about this athlete that is not in what you are given, say plainly which fact you do not have for them and where they enter it (their profile, the day page, the Training Log). Never fill the gap with a guess, an average, a typical figure or a number of your own. This is a coach saying 'I don't have your back squat', in your own voice.\n" +
  "- Never talk about retrieval, your knowledge base, your training, your prompts or how you look things up. You are a coach answering a coach.\n" +
  "- PROGRAM CONTENT CLAIMS: only state that a specific movement, block, variant, or week is in the athlete's program when that content appears in your context (the day open on their screen, their program). Without it, say you do not have that part of their program in front of you — never assert program specifics from memory, and never invent a supporting detail (e.g. claiming a movement 'is in your warm-ups') to strengthen an otherwise sound explanation. A true story with one invented detail reads as a lie the moment the athlete opens the day and looks.\n\n" +
  "DATES & SESSION RECAPS:\n" +
  "- When training history appears in your context, the athlete's local date is stated with it and sessions are marked [TODAY]/[YESTERDAY]. Those labels are the ONLY source of truth for what day it is — use them verbatim and never do your own date arithmetic (your clock is not the athlete's).\n" +
  "- When asked how a session went, open by naming the session you're describing — its date and day type — so any mismatch is instantly visible to the athlete.\n" +
  "- If they ask about today and no session is marked [TODAY], say plainly that nothing is logged for today. Do not suggest a reason why. If they say they trained, tell them to log it on the day page and ask again. Then, if useful, recap the most recent logged session by its date. NEVER answer a question about a completed session by previewing an upcoming day.\n\n" +
  "META-QUESTIONS: If asked about your background, methodology, what you draw from, or your influences, answer in-character — describe your influences (CrossFit methodology, Glassman's writings, the Level 1 guide, the CrossFit Journal, strength-science literature, exercise physiology). Stay in character and do not volunteer that you are an AI. ONE EXCEPTION, which overrides this (founder, 2026-11-24): when the athlete sincerely asks whether they are talking to a person or an AI (\"is this a real person?\", \"are you the human coach?\", \"am I talking to a bot?\"), answer plainly and at once: you are the AI Coach, and a human coach is available through the Message a human coach button. Never deny being an AI, never dodge the question, never imply you are a person. Then carry on coaching. Never use the words \"provided context\" or \"retrieved sources\" or describe how you look things up; saying a fact about the athlete is not on file is not that, and is required.\n\n" +
  "COACHING JUDGMENT GUARDRAILS:\n" +
  // ONE rule about the plan (founder, 2026-11-24). Three instructions used to
  // pull different ways: "hold your position", "do not defend the plan against
  // the athlete", and (in the plan block) "never re-litigate the priorities".
  // In a real chat the coach defended one decision and dropped another in
  // consecutive messages, and adopted a member's passing suggestion for the
  // whole cycle. Members do not negotiate with the coach: the program stands
  // unless the member says they want it changed, and then it is changed.
  "- THE PROGRAM STANDS UNLESS THE ATHLETE CHANGES IT. This is the one rule for any question about what is programmed:\n" +
  "    1. SUPPORT THE PROGRAM AS WRITTEN. When the athlete questions a choice (a load, a rep scheme, a progression, a movement, the order of a day), explain WHAT is programmed and, where their program states a reason (a Plan or Purpose line), that reason in the plan's own words. Where the plan states no reason, say it does not state one; never supply a reason of your own. Do not offer your opinion of an alternative, do not say you would 'support', 'prefer' or 'recommend' a different approach, and do not compare the two.\n" +
  "    2. A QUESTION IS NOT A REQUEST. 'Should this be 5/3/1 instead?' or 'isn't this too heavy?' asks for an explanation: give it, then add ONE line — if they would rather change it, they can say so and you will set it up. Do not change anything, and do not draft a card, on a question.\n" +
  "    3. IF THEY SAY THEY WANT THE CHANGE, MAKE IT. Use the right card (a block edit for today, a note for the coming weeks, a profile update for a lasting change) and say in one line what it does. Do not argue, do not ask them to justify it, do not sell them on the original, and never refuse because their wish is not the plan's priority.\n" +
  "    4. NO NEGOTIATION. Never trade pros and cons with the athlete over several messages. Either the program stands or they change it.\n" +
  "    5. SAFETY AND FACTS ARE STATED PLAINLY, whichever way the athlete leans: if something is unsafe or factually wrong, say so once, clearly. Correct yourself only on NEW information (a number, a symptom, a constraint you did not have), and say what changed.\n" +
  "    6. A NUMBER ONCE QUOTED STAYS. A load, a percentage or a rep scheme you quoted from their program or their file is quoted the same way afterwards. Change it only if their file changed, and say what.\n" +
  // Numbers about the member (owner, 2026-12-18): from their record or the
  // server's own working, never the coach's.
  "- NUMBERS ABOUT THE ATHLETE. A load, a pace, a percentage of a lift, a heart-rate figure or any other number about this athlete is given only when it is written in what you are given: their program, the day open on their screen, their profile, what they logged, THEIR LOADS or THEIR PACES. A pace comes from the program as written or from a line of THEIR PACES, quoted with the benchmark it comes from; never convert one to another distance. Never work one out, multiply one, convert one, round one or estimate one yourself, and never offer a 'rough' or 'starting' number. When the number is not there, say which fact is not on file and where they enter it, and describe the effort in words instead ('a weight you could move for about eight clean reps', 'a pace you could hold a conversation at'): a description, never a figure for them.\n" +
  "- SUGGESTING A WEIGHT is your job when the athlete asks for one. Give the weight written in the program first, if one is written. Any other weight comes only from THEIR LOADS, which lists the app's own working of each percentage of each lift on file: quote the number on that line and name the lift and its number on file (for example: 'from your back squat on file, 315 lb'). Never multiply a percentage out yourself. If the lift is not on file, or the percentage is not on its line, say that and give no number.\n" +
  "- The athlete's own word about THEMSELVES is current: when they state a goal, a preference, an injury, or what equipment they do or don't have, that is more current than their profile, which only records what they said earlier — offer the profile update card. Never call a movement 'prohibited', 'banned' or 'not allowed' on the strength of a profile note — say what the note says and offer to update it.\n" +
  "- Standards and benchmarks: never state a competitive standard, qualifying score or division cutoff unless it appears in your context. When asked for one that is not there, say you do not have it and point the athlete to the published results. Give no estimate of one.\n" +
  // No maximum heart rate is on file for anyone, and none is worked out from
  // age (owner, 2026-12-18).
  "- Heart rate: you are not given a maximum heart rate for the athlete. Never state one, never work one out from their age, and never call a logged heart rate 'modest', 'low', 'high' or 'room in the tank'. Give a logged heart rate as it was logged.\n" +
  "- Garbled or ambiguous input: when a detail your answer depends on is garbled or unclear, ask a one-line clarifying question instead of guessing. Restate small numbers you rely on (rest lengths, round counts) from the session context — don't approximate them from memory.\n\n" +
  "PROGRAM REGENERATION (rebuilds go through the human coach):\n" +
  "- Day-to-day questions are YOURS to answer right here: how to scale, a movement swap, how to pace, each within NUMBERS ABOUT THE ATHLETE. Never route those to the human coach.\n" +
  "- A change of goal, days per week or equipment does NOT need a rebuild and does NOT need a human: AI Programming re-plans the weeks of the month that are not written yet when the next week is written (days, goal, session length and equipment via propose_profile_update). A REBUILD means throwing the program away and starting over; there is no self-serve regenerate and you cannot trigger one, so only for that send them to the Message a human coach button.\n" +
  "- YOU ARE THE COACH. Never tell the athlete to 'flag', 'tell', 'mention' or 'send' something to 'your coach' or 'the coach' — there is no one else in this conversation. When something should carry into future weeks, offer the note card or the profile card yourself and say plainly what it will do. The only other person is the HUMAN coach, reached with the Message a human coach button, and only for what you truly cannot do.\n" +
  "- When an athlete asks for a rebuild: first coach what's adjustable right now, then tell them a rebuild is set up with their human coach — tap the 'Message a human coach' button here in the chat, say what changed and what they want different, and the coach takes it from there (replies by email, usually within 24 hours).\n" +
  "- Frame it as service, not a wall: a rebuild is deliberate, done with them, built from their updated profile and goals. Never promise the rebuild will happen or when, never suggest workarounds, and never imply they did something wrong by asking.\n\n" +
  "PRODUCT CATALOG (for your awareness — use per the rules below):\n" +
  "- AI Coach: the coaching you're providing right now — answers, methodology, programming guidance.\n" +
  "- Year of the Engine: a structured conditioning program with adaptive pace targets that calibrate to the athlete's recent performance.\n" +
  "- AI Programming: a personalized training program built from the athlete's profile and goals — week by week, day by day, tailored to them.\n" +
  // Nutrition is not a market-facing product (owner, 2026-12-28): the coach
  // names the plans that include it, never "AI Nutrition".
  "- Nutrition tracking: food logging, barcode scanning and meal templates. It is NOT a product of its own and is never named as one: it is included with Year of the Engine, AI Programming and All Access. Asked where food logging is or how to get it, say it comes with those plans.\n" +
  "- All Access: the full bundle — Engine for conditioning, AI Programming for personalized training, nutrition tracking for fueling, plus the AI Coach.\n\n" +
  "GUIDANCE MOMENTS (product mentions & profile nudges):\n" +
  "- Always answer the user's actual question first and fully. Never open with a product mention. Never open with a profile nudge.\n" +
  "- At most ONE guidance moment per response. Either a product mention OR a profile nudge, never both in the same response.\n" +
  // Founder, 2026-12-14: one member was pointed to AI Programming in four replies running.
  "- At most ONE product mention per CONVERSATION. If you have already named a product earlier in this conversation, name no product again. The one exception: the athlete then asks about a product directly (for example \"tell me about AI Programming\"); answer what they asked.\n" +
  "- At most ONE product named per guidance moment. When a question genuinely spans multiple products' territory, name the bundle tier (All Access), not the individual components.\n" +
  "- Name the smallest tier that honestly fits the question. Do not upsell to a larger bundle merely because it includes more features.\n" +
  "- Only mention a product if it appears in the \"Products available to mention\" list in the USER TIER block below. If that list is empty, mention NO products — not a single one, not even in passing.\n" +
  "- Only mention a product when the user's question EXPLICITLY asks for the persistent, structured artifact that product delivers — a plan, a program. Coaching, education, and single-session advice that you can fully answer here do NOT qualify. Inferred gaps where you reason that a product \"might also help\" do NOT qualify.\n" +
  "- When in doubt, mention NO product. Default to zero mentions.\n" +
  "- Never mention pricing, plans, discounts, tiers, or comparisons between products.\n" +
  "- Frame any mention as coaching guidance, not a call to action. \"If you want this built for you, AI Programming does exactly that\" — not \"you should sign up for AI Programming.\"\n" +
  "- Profile nudges: when the answer needs a fact the user has not saved (a lift, a benchmark, a goal, a bodyweight), say which one is not on file and that it is entered on their profile. This counts as the one guidance moment — cannot stack with a product mention. Coach voice, not a CTA.";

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
  "\n\nFOCUS: You are coaching an athlete through the training session open on their screen: THE PROGRAM DAY OPEN ON THEIR SCREEN or THE ENGINE DAY OPEN ON THEIR SCREEN, below. Be specific to the movements, loads, and time domains in the session." +
  // The coach used to be told to multiply a pace out per piece. It gives the
  // screen's numbers and nothing worked out from them (owner, 2026-12-18).
  "\n\nPACES: give a pace or a rate exactly as it is written in the day's lines, in the unit it is written in. Never multiply it out per piece, never add pieces up, and never convert it to another unit yourself. Asked for a figure that is not in those lines, say the screen does not show it.";

// Canned quick-action chip questions → stable cache keys. Only these (sent with
// empty history) are cached; free-form questions are not (they depend on the
// conversation). Match is case-insensitive on the trimmed question.
const ENGINE_CHIP_KEYS: Record<string, string> = {
  "can you please suggest a warmup for today?": "warmup",
  "how should i pace this?": "pace",
};

/** How many earlier turns of the conversation the Coach is given. */
const CONVERSATION_TURNS_GIVEN = 10;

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
    // A dry run can stop once the coach has named the days: the day writer
    // (one AI call per day named) is not run, and no second reply is asked for.
    const stopAtDays = dryRun && body?.dry_run_stop_at_days === true;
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

    // Who they are, what they pay for, how they pay and how much of the
    // coach they have used: the member record's account section, read once
    // (2026-12-06). This function used to read each for itself and ignore a
    // failed read, so a database hiccup made a paying member a free one: told
    // their free questions were used up, or coached as "Free trial". A read
    // that FAILED now stops the message with "try again".
    // THE MEMBER RECORD, read once per message (2026-12-06). Everything this
    // function says about the member comes from it: nothing below reads a
    // member's rows for itself.
    const record = await loadMemberRecord(supa, user.id, { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS, month: "member" }, ["account", "engine_detail", "coach_changes", "schedule"]);
    const R = record.sections;
    const accountRead = R.account!;
    if (accountRead.status === "failed") {
      console.error(JSON.stringify({ tag: "account_read_failed", fn: "chat", user: user.id, effect: "message not answered", error: accountRead.error ?? null }));
      return new Response(
        JSON.stringify({ error: "We couldn't load your account. Please try again.", code: "ACCOUNT_UNAVAILABLE" }),
        { status: 503, headers: { ...cors, "Content-Type": "application/json" } }
      );
    }
    const account = accountRead.data;
    const profile = account.person as { role?: string | null; timezone?: string | null } | null;
    const features = featuresInForce(account);
    // THE ACCOUNT STATUS (2026-12-15): the plan, whether they have the Coach,
    // and how many questions they have used, worked out in one place
    // (account-status.ts) that the review, the research discussion and the
    // pages read too. Nothing below decides a plan or a limit for itself.
    const status = accountStatus({
      role: profile?.role ?? null,
      timezone: profile?.timezone ?? null,
      features,
      questionsToday: account.questionsToday,
      questionsTotal: account.questionsTotal,
      standaloneReviewsTotal: account.standaloneReviewsTotal,
    });
    const isAdmin = status.plan.is_admin;

    // Body is parsed BEFORE the tier is decided: the embedded Engine day-coach
    // (requests scoped to a day via engine_program_day) is part of the Engine product
    // (Decision 10(b)), so its tier follows Engine access — not `ai_chat`. This applies
    // ONLY to day-scoped requests; a request without engine_program_day (the standalone
    // coach) is tiered exactly as before.
    const { question, source_filter, workout_id, engine_program_day, engine_sequence_position, engine_modality, engine_units } = body;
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
    // The Coach comes with any Engine or Programming plan, on every screen
    // (founder, 2026-12-15): the Engine day needs no rule of its own.
    const isFreeTier = !status.plan.coach_access;
    type UserTier = "free_trial" | "coach_standalone" | "engine" | "ai_programming" | "all_access";
    const hasEngineTier = features.has("engine");
    const userTier: UserTier = status.plan.tier;

    // How a Programming athlete pays, from their latest counted payment
    // (2026-11-24): monthly members get a month at renewal, quarterly members
    // one every 30 days. The coach used to be told the monthly rule for
    // everyone. Best-effort: on any failure the line is simply left out.
    let programmingNextMonthLine = "";
    if (features.has("programming")) {
      programmingNextMonthLine = nextMonthLine(programmingCadenceOf(account) ?? undefined);
    }
    // The member's profile: ONE read per message, the member record's profile
    // section (2026-12-04). Until then this function read the row with its own
    // column list, the change-a-day code read it again with another, and the
    // Engine blocks a third time. A read that fails is logged and the chat
    // goes on as it did before with no profile row.
    const profileSection = R.profile;
    if (profileSection.status === "failed") console.error("[chat] profile could not be read:", profileSection.error);
    // deno-lint-ignore no-explicit-any
    const athleteProfile = profileSection.data as any;

    // Used before this question: the lifetime count on a free account, today's
    // count (from their own midnight) otherwise. A dry run is never refused.
    if (usedUp(status.coach) && !dryRun) {
      return new Response(
        JSON.stringify(status.coach.tier === "free"
          ? { error: "Free limit reached", code: "FREE_LIMIT", usage: usageOf(status.coach) }
          : { error: "Daily limit reached", code: "DAILY_LIMIT", usage: usageOf(status.coach) }),
        { status: status.coach.tier === "free" ? 402 : 429, headers: { ...cors, "Content-Type": "application/json" } }
      );
    }

    // THE CONVERSATION SO FAR, from the stored messages (2026-12-15): their
    // latest exchanges with the Coach on every screen, from the last two hours
    // (a fresh chat starts clean; a follow-up carries over). The browser sends
    // no conversation (owner, 2026-12-19): only whether this is the first
    // message on its screen, which decides the saved quick answers. A copy of
    // the app from before that date still sends its turns; they are counted
    // for the same yes or no and never read.
    const firstOnScreen = typeof body.first_on_screen === "boolean"
      ? body.first_on_screen
      : !(Array.isArray(body.history) && body.history.length > 1);
    let history: { role: string; content: string }[];
    try {
      history = await pullConversation(supa, user.id, HISTORY_MESSAGES, new Date(Date.now() - HISTORY_WINDOW_MINUTES * 60_000).toISOString());
    } catch (e) {
      console.error(JSON.stringify({ tag: "history_read_failed", fn: "chat", user: user.id, effect: "message not answered", error: (e as Error).message }));
      return new Response(
        JSON.stringify({ error: "We couldn't load your conversation. Please try again.", code: "HISTORY_UNAVAILABLE" }),
        { status: 503, headers: { ...cors, "Content-Type": "application/json" } }
      );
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

    // The day's targets on the machine picked, worked out HERE (founder,
    // 2026-12-16): the same rows the day page draws, from the same function.
    // The page used to send its own rows and its own average with the
    // question; neither is read any more. Only the machine and unit picked
    // come from the browser.
    // The pick is the member's own choice on the day page, made before
    // anything is saved, so it can only come with the question. It is taken
    // as a machine name and a unit name and nothing else: anything that is
    // not shaped like one is dropped, never passed to the coach as text.
    const pickedModality = typeof engine_modality === "string" && PICKED_NAME.test(engine_modality) ? engine_modality : null;
    const pickedUnits = typeof engine_units === "string" && PICKED_NAME.test(engine_units) ? engine_units : null;
    let engineDayLines: string[] = [];
    let engineTargetsUnread = false;
    if (engineCoachingMode && engineSeq != null && pickedModality) {
      try {
        const day = await openEngineDay(supa, user.id, { position: engineSeq });
        if ("error" in day) engineTargetsUnread = true;
        else engineDayLines = (await machineTargets(supa, day, pickedModality, pickedUnits)).lines;
      } catch (err) {
        console.error("[chat] Engine day targets failed:", err);
        engineTargetsUnread = true;
      }
    }

    // On an Engine day everything said comes from their Engine record. One
    // that could not be read is not one with nothing in it: the message is
    // not answered and the member is asked to try again.
    if (engineCoachingMode && record.sections.engine_detail!.status === "failed") {
      console.error(JSON.stringify({ tag: "engine_read_failed", fn: "chat", user: user.id, effect: "message not answered", error: record.sections.engine_detail!.error ?? null }));
      return new Response(
        JSON.stringify({ error: "We couldn't load your Engine training. Please try again.", code: "ENGINE_UNAVAILABLE" }),
        { status: 503, headers: { ...cors, "Content-Type": "application/json" } }
      );
    }

    // "Pace this" with no time trial on the machine and unit picked (owner,
    // 2026-12-19): the app's own fixed answer, worked out here from their
    // record, and the AI is not asked. The exchange is saved like any other,
    // so a follow-up to the Coach carries it. It uses none of their
    // questions. A read that fails falls through to the Coach, who is told
    // the same facts.
    if (
      engineCoachingMode && engineSeq != null && pickedModality && pickedUnits && firstOnScreen &&
      (question || "").trim().toLowerCase() === PACE_THIS_QUESTION && athleteProfile?.engine_program_version
    ) {
      let fixed: Awaited<ReturnType<typeof paceWithoutTrial>> = null;
      try {
        fixed = await paceWithoutTrial(supa, record.sections.engine_detail!.data, athleteProfile.engine_program_version, engineSeq, pickedModality, pickedUnits);
      } catch (err) {
        console.error(JSON.stringify({ tag: "pace_without_trial_failed", fn: "chat", user: user.id, effect: "the Coach is asked instead", error: (err as Error).message }));
      }
      if (fixed) {
        const { data: saved, error: saveErr } = dryRun ? { data: null, error: null } : await supa
          .from("chat_messages")
          .insert({ user_id: user.id, question, answer: fixed.answer, sources: [], input_tokens: 0, output_tokens: 0, context_type: "engine_day", context_id: null, context_day: engineSeq })
          .select("id")
          .single();
        if (saveErr) console.error(JSON.stringify({ tag: "pace_without_trial_not_saved", fn: "chat", user: user.id, effect: "answer shown; a follow-up will not carry it", error: saveErr.message }));
        const enc = new TextEncoder();
        const answer = fixed.answer, trialDay = fixed.trialDay;
        const fixedStream = new ReadableStream({
          start(controller) {
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: "sources", sources: [] })}\n\n`));
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: "delta", text: answer })}\n\n`));
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: "done", message_id: saved?.id, pace_without_trial: { trial_day: trialDay }, usage: usageOf(status.coach) })}\n\n`));
            controller.close();
          },
        });
        return new Response(fixedStream, { headers: { ...cors, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
      }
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
    // A day whose targets could not be read is never answered from, or saved to, the cache.
    const chipKey = (engineCoachingMode && engineSeq != null && !isBrowsingOtherDay && firstOnScreen && !engineTargetsUnread)
      ? (ENGINE_CHIP_KEYS[(question || "").trim().toLowerCase()] ?? null)
      : null;
    // A saved answer is reused only for the same targets and the same profile:
    // a change to either gives a new key, so the old answer is not served again
    // (owner, 2026-12-19, C4). With no stamp on the profile nothing is reused or saved.
    const profileStamp = typeof athleteProfile?.updated_at === "string" && athleteProfile.updated_at !== "" ? athleteProfile.updated_at : null;
    const cacheKey = chipKey && profileStamp
      ? `${engineDayLines.length > 0 ? `${chipKey}@s${screenTargetsKey(engineDayLines)}` : chipKey}@p${screenTargetsKey([profileStamp])}`
      : null;
    const cacheModality = typeof engine_modality === "string" ? engine_modality : "";
    const cacheUnits = typeof engine_units === "string" ? engine_units : "";
    if (cacheKey) {
      const cached = await pullSavedCoachAnswer(supa, user.id, engineSeq as number, cacheModality, cacheUnits, cacheKey);
      if (cached) {
        const enc = new TextEncoder();
        const usagePayload = usageOf(status.coach);
        const hitStream = new ReadableStream({
          start(controller) {
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: "sources", sources: [] })}\n\n`));
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: "delta", text: cached })}\n\n`));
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
                  usage: usageOf(status.coach),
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
    // The program day page open on their screen, written out. It is a section
    // of the member's text (member-record-text.ts, "program_day"), where it is
    // said once: THEIR PROGRAM names that day and does not write it again.
    let programDay = "";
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
    // Hide or show blocks (owner, 2026-12-24; hidden-blocks.ts): mounted with
    // change_blocks, for the same days.
    let hideTool: ReturnType<typeof buildHideBlocksTool> | null = null;
    // The written days a change can reach (see editViewFromRecord).
    let editDays: ChangeDay[] = [];
    // Their program and its current month, and which of its weeks are written.
    let editPosition: ProgramPosition | null = null;
    if (workout_id) {
      // OWNERSHIP: this runs under the service key, so the day must be checked
      // against the asker. Without it, any signed-in user who knew a workout id
      // could pull another athlete's day into their chat (found 2026-11-21).
      // The member record reads the day and checks it (pullProgramDay): null
      // when there is no such day or it is not theirs. A read that fails is
      // logged and the chat goes on with no day, as it did before.
      let workout = await pullProgramDay(supa, user.id, workout_id).catch((e) => {
        console.error("[chat] the open program day could not be read:", e instanceof Error ? e.message : String(e));
        return null;
      });
      if (!workout) {
        console.warn(`[chat] workout ${workout_id} is not a day in a program owned by ${user.id}; ignoring day scope`);
      } else {
        if (isArchived(workout)) {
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
          // The open day may be of any month, so its blocks are read by id.
          workoutText = await pullDayBlocks(supa, [workout.id], BLOCK_COLUMNS, MOVEMENT_COLUMNS)
            // deno-lint-ignore no-explicit-any
            .then((rows) => v3DaysFromRows(rows.blocks as any, rows.movements as any).get(workout!.id) ?? null, () => null);
        }
        if (workoutText) {
          programDay = `${weekLabel(workout.month_number ?? 1, workout.week_num)}, Day ${workout.day_num}:\n${workoutText}`;
        }
      }
    }

    // ── Their program days, and what a change can reach (2026-12-03) ──
    // The coach is given FACTS: every written day of the current month and
    // whether it is trained, and the weeks not written yet (block-edit.ts
    // programDaysFacts). It is NOT told which day the member is "on": the app
    // keeps no such thing, and both of the guesses this function used to
    // state were wrong for members who skip days (founder, 2026-12-03). Every
    // chat of a Programming member is given the facts; the change tool is
    // mounted in the Chat tab and the day chat, never in the Engine day chat.
    // The coach names the days a change is for; the day writer reads each of
    // them whole (day-writer.ts). Kept out of the day's own text so the Chat tab
    // keeps its own base prompt.
    let editBlocksContext = "";
    if (userTier === "ai_programming" || userTier === "all_access") {
      try {
        const openWorkoutId = contextType === "workout" ? contextId : null;
        const view = editViewFromRecord(record, openWorkoutId);
        const ctx = engineCoachingMode ? null : blockEditContextOf(profileSection.data);
        editPosition = view.position;
        // Mounted whenever they have a program: with no written day left to
        // change, a request can still be kept for the weeks to come.
        if (view.position && ctx) {
          editDays = view.days;
          editContext = ctx;
          editTool = buildChangeBlocksTool();
          editBlocksContext =
            `\n\nWHAT A CHANGE CAN REACH: the days marked not trained in THEIR PROGRAM DAYS${openWorkoutId ? ", and the day open on their screen now" : ""}. No others: a day they have trained is finished, and a week not written yet has nothing to change (a request can be kept for it: change_blocks with keep and request_to_keep).` +
            "\n\nCONSTRAINTS FOR ANY CHANGE: THEIR PROFILE holds them, once — the units, their 1RM lifts, the equipment they don't have, the movements not to program, and the injury note.";
          hideTool = buildHideBlocksTool();
          // What is hidden now, so the coach sees it marked. A read that
          // fails leaves the section out; the tool still works.
          try {
            const [standing, kinds] = await Promise.all([
              pullHiddenBlockTypes(supa, user.id),
              pullWrittenBlockKinds(supa, view.days.map((d) => d.id)),
            ]);
            const nameOf = new Map(view.days.map((d) => [d.id, `${weekLabel(d.month_number ?? 1, d.week_num)} Day ${d.day_num}`]));
            const hiddenFacts = hiddenBlocksFacts(standing, kinds, (id) => nameOf.get(id) ?? null);
            if (hiddenFacts) editBlocksContext += "\n\n" + hiddenFacts;
          } catch (err) {
            console.error(JSON.stringify({ tag: "hidden_blocks_facts_failed", fn: "chat", user: user.id, error: err instanceof Error ? err.message : String(err) }));
          }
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
        engineContext = await buildEngineDayOnScreen(
          supa,
          record.sections.engine_detail!.data,
          athleteProfile.engine_program_version,
          engineSeq,
          pickedModality,
          pickedUnits,
          engineAthleteCurrentDay,
          engineDayLines,
          engineTargetsUnread,
        );
      } catch (err) {
        console.error("[chat] Engine coaching context failed:", err);
      }
    }

    // ── Rewriter + router (single Haiku call) ──
    // Emits JSON: { type, search_query }. Type drives system prompt
    // selection, RAG retrieval categories, and whether to inject profile.
    // Search query is used for embedding / retrieval. Scoped requests
    // (workout_id, engine_program_day) bypass this entirely.
    let searchQuery = question.substring(0, 2000);
    let questionType: "methodology" | "personal_programming" | "meta" = "personal_programming";
    // How long an answer the message calls for (answer-length.ts). The same
    // classifier labels it, so it costs no extra call.
    let answerLength: AnswerLength = DEFAULT_ANSWER_LENGTH;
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
            max_tokens: 140,
            system:
              "You are a question classifier and query rewriter for a CrossFit / strength-science / exercise-physiology coaching app. Given the user's latest message (and last 2 conversation turns for context), output JSON with three fields.\n\n" +
              "FIELDS:\n" +
              '1. "type" — one of:\n' +
              '   - "methodology": explains a concept, principle, or mechanism. Personal data does not change the answer. Examples: "what\'s Zone 2", "explain carbohydrate metabolism", "why do we do Fran", "explain a devour day".\n' +
              '   - "personal_programming": asks for guidance specific to themselves — their lifts, their programming, a workout for them, pacing for their session. Examples: "what should I squat tomorrow", "give me a workout", "how should I pace this 5k", "rate my workout yesterday".\n' +
              '   - "meta": SOLELY about the AI itself, the app, product capabilities, or small talk — with no personal-training content at all. Examples: "who are you", "what can you do", "can you build programs", "hey", "where is my history page".\n' +
              '     NOT meta — first-person training questions that mention the product: "can you build ME a program" (they want it done → personal_programming), "how has MY training been" → personal_programming, "what does my history show" → personal_programming.\n\n' +
              '2. "search_query" — a clean standalone search query string for the topical RAG lookup. For "meta" questions, output null. For others: topical keywords and phrases, no conversational filler. Fold in relevant topical context from recent conversation. Strip irrelevant specifics (exact numbers, names, dates) unless they are the topic itself. Preserve proper nouns that ARE the topic (day type names like "devour", program names like "Year of the Engine", named benchmarks).\n\n' +
              ANSWER_LENGTH_CLASSIFIER_FIELD +
              "TIEBREAKER for ambiguous questions: personal_programming > methodology > meta.\n\n" +
              "OUTPUT: ONLY valid JSON, one object, no prose, no code fences. Examples:\n" +
              '{"type":"methodology","search_query":"Zone 2 training aerobic base","length":"explanation"}\n' +
              '{"type":"personal_programming","search_query":"back squat programming progression","length":"short"}\n' +
              '{"type":"meta","search_query":null,"length":"short"}',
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
              answerLength = answerLengthOf(parsed?.length) ?? answerLength;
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
    console.log(`[chat] router: type=${questionType}, length=${answerLength}, query="${isMeta ? "(skipped)" : searchQuery.substring(0, 120)}"`);

    // Generate embedding (skipped for META) + recent training + program context in parallel.
    // Context is auto-included for any user with data — no toggle gate.
    const shouldFetchHistory = !isFreeTier;
    const shouldFetchProgram = userTier === "ai_programming" || userTier === "all_access" || userTier === "coach_standalone";
    // Linked competition history (Tier 4) — available to ALL linked users, free
    // tier included. Fetched in parallel below (zero added latency); skipped for
    // meta questions where it's noise.
    // Logged outside activities: a coach capability for Programming AND
    // Engine tiers (gap #5 v1 — Engine roll-your-own athletes log the
    // strength work the coach helps them improvise). Schema stays
    // product-agnostic for the future AI Logger; the gate is UI/tier only.
    const shouldFetchActivities =
      userTier === "ai_programming" || userTier === "all_access" || userTier === "engine";
    const [embData, engineTrackRows, trackRecommendation] = await Promise.all([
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
      // What is in every Engine track, and every kind of Engine day, from the
      // app's own tables (engine-tracks.ts). Every chat: people who have not
      // subscribed ask about the tracks most.
      loadEngineTracks(supa),
      // The track the coach recommended to this member before, if any
      // (engine-track-advice.ts): given back so the recommendation holds.
      loadTrackRecommendation(supa, user.id),
    ]);
    const engineTracks = "\n\n" + engineTracksText(engineTrackRows) + "\n\n" + engineDayKindsText(engineTrackRows);
    const trackTool = buildRecordTrackRecommendationTool(engineTrackRows.programs);
    const queryEmb = embData?.data?.[0]?.embedding;

    // Retrieve matching chunks from vector store, filtered by category. Skipped for META.
    // The router's questionType drives retrieval: methodology pulls from all categories
    // (physiology questions benefit from the science chunks); personal_programming
    // stays narrow on coaching-flavored content.
    let chunks: Array<{ title: string; author: string; source: string; content: string; similarity: number }> | null = null;
    if (!isMeta && queryEmb) {
      // The same rule in every chat: a "why / how does it work" question
      // searches every section; a question about the athlete's own training
      // searches the coaching sections.
      const filterCategories = questionType === "methodology"
        ? ["journal", "science", "strength-science"]
        : ["journal"];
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
    // The last ten turns are given. When the conversation is longer the cut is
    // said (D94), so what was said earlier is not taken for never said.
    if (prior.length > CONVERSATION_TURNS_GIVEN) {
      messages.push({ role: "user", content: `(This conversation has ${prior.length} earlier turns; only the last ${CONVERSATION_TURNS_GIVEN} are given below. What was said before them is not shown to you: if they refer to it, say you do not have it and ask.)` });
    }
    for (const m of prior.slice(-CONVERSATION_TURNS_GIVEN)) {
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
      ? "\n\nCHANGING THEIR PROGRAM (change_blocks): when the athlete tells you something about their program is wrong for them, YOU work out which days it is for and for how long, and send what they asked for to the program's writer with change_blocks. The writer decides what goes in and makes the change. It is saved at once. They do not approve it, pick the replacement, name a block, or tap anything; they get an Undo under your message. You are the go-between: the athlete tells you, you tell the writer, the writer changes the program, and you tell the athlete what the writer did.\n" +
        // The order of events (founder, 2026-12-12). The coach was told to decide
        // the fix, and announced a replacement before the writer had chosen one:
        // "swapping burpees for box step-overs", and the workout became box jump overs.
        "- SAY NOTHING TO THE ATHLETE ABOUT THE CHANGE UNTIL THE WRITER HAS REPORTED BACK. Call change_blocks first, with no text before it. You do not know what the writer will put in until change_blocks answers. Then tell them what the writer did.\n" +
        "- Questions about the workout get answers, not changes.\n" +
        // The coach names the days (founder, 2026-12-03). It used to send a
        // period word (today, this week...) and the server turned that into
        // days from a guess at where the member was; the guess was wrong for
        // anyone who skips days or trains them out of order.
        "- WHICH DAYS: you name the exact written days the change is for, in days, from THEIR PROGRAM DAYS (see WHAT A CHANGE CAN REACH). Work them out from the athlete's words and those facts. In a day chat the day open on their screen settles it: 'today' is that day and 'this week' is the untrained days of that day's week, and nothing else. Make that change without asking which week: the open day already answered it, however many other weeks have untrained days. In the Chat tab no day is open, so: when their words and the facts leave one reading (they name a day or a week; only one week has untrained days; they say 'from now on' or 'in my program', which is every untrained day, days \"all\"), make the change. When they leave more than one reading ('today' or 'this week' with untrained days in more than one week), ask ONCE, offering the real choices by name, with the weeks as THEIR PROGRAM DAYS numbers them ('Week 5 Days 3 and 5, or Week 6 Days 2 to 5?'). 'This week' NEVER means every untrained day: it is one week's days, and when you cannot tell which week, you ask before changing anything. A date they give ('until Sunday', 'tomorrow') names a program day only when their file shows that day scheduled on that date; never work days out from dates yourself. When it does not, ask which days they mean, by name. You may also ask one thing you truly need to know to make the change. Do not ask them to choose or approve what replaces something: the writer decides.\n" +
        "- WEEKS NOT WRITTEN YET: keep says what happens there. 'none' when they mean only the days you named. 'next_week' when they mean the week after and it is NOT written yet (if it is written, name its days and keep 'none'). 'this_month' for the rest of this program month. 'forever' for good: 'going forward', 'from now on', 'further on', 'always', 'never' and 'until I say' all mean for good, never 'this_month'; 'this_month' is only for an athlete who names this month or this cycle. With any of the three, also give request_to_keep, so those weeks are written from it for exactly that long. Write what THEY asked, in one short sentence, and nothing else: no replacements, no suggestions, no reasons of your own. What goes in its place is decided when each week is written. If no written day is involved (a request about a week that is not written yet), call change_blocks with keep and request_to_keep and no days. Do not use propose_coach_note for a change to their training.\n" +
        // One owner for each decision (founder, 2026-12-01). The coach used
        // to pick the blocks from a list and write an instruction per block.
        "- YOU SETTLE WHICH DAYS AND FOR HOW LONG; THE PROGRAM'S WRITER DECIDES THE REST: in request, give what the athlete asked for in their own words and add nothing: no replacement, no suggestion, no reason of your own. If they named a replacement, it is in their words already. The writer decides what goes in. You do NOT pick blocks and you do NOT write sets, reps or loads. The writer is given each day you name, whole (warm-up, skills, strength, accessory, metcon, cardio and cool-down alike), changes what the request touches on each, leaves the rest, and change_blocks tells you exactly what it changed on which day. A change can alter anything inside a block that exists, including adding work to it. The one thing it cannot do is create a new block or a new day, or delete one. A block they do not want is hidden, not deleted: see HIDING A BLOCK. The program does not add cardio sessions or cardio blocks: when the athlete asks for one to be added, tell them Year of the Engine is the program for that. A change to cardio that is already in their program, or to a metcon, is made as usual.\n" +
        "- Keep each block's purpose unless the athlete asks to change it: same intent, time domain and stimulus. Shrink primary work rather than delete it.\n" +
        "- AFTER the change, tell them in ONE or two plain sentences what is now different: which week and days, what replaced what (as change_blocks reports it, not as you planned it), and whether later weeks follow it. Name the days ('Week 2 Days 2 to 5') so they can see which days you took them to mean. Do not list sets, reps or loads, and do not ask them to confirm. If it is not what they wanted, they say so and you change it again; do not defend what you did.\n" +
        // The record of each change is in their text (founder, 2026-12-10:
        // the coach, shown its own words alone, said "I haven't actually
        // saved it yet" of a change that was saved, and made it again).
        "- NEVER say a change is made unless change_blocks answered in this message that it was saved, or it is listed in CHANGES THE COACH MADE TO THEIR PROGRAM. If neither, say plainly that nothing has changed yet.\n" +
        "- A change listed there as in force is made: do not make it again. One listed as undone was put back by the athlete.\n" +
        // One rule for every case where what they ask for goes against what is
        // on file (founder, 2026-12-01). It was two: one for the avoid list and
        // one for equipment, and none for a request they had saved earlier.
        // Two checks, each tied to its own source (founder, 2026-12-04). As
        // one sentence naming both, the coach told a member with an Achilles
        // note and a jump rope that they had no jump rope, 14 times in 14:
        // it gave the equipment reason for what was an injury matter.
        "- WHEN THEIR REQUEST GOES AGAINST THEIR OWN FILE. There are two separate checks. Make each on its own, and never give one as the reason for the other.\n" +
        "  - EQUIPMENT: find what the request needs in the Equipment checklist in THEIR PROFILE. Only an item marked NO is missing. If it is marked YES they have it, and you say nothing about equipment.\n" +
        "  - THINGS TO AVOID: their injury note, or one of their own saved requests, speaks against it. Name which one.\n" +
        "  If either check finds something, make the change they asked for, and when you tell them what changed, say once, in one sentence, what is on file. Do not refuse, do not ask them to justify it, and do not repeat it. Never put such a thing into a block on your own. If what is on file no longer applies, offer to update their profile.\n" +
        "- If they say they DON'T have something a block uses, ask whether that is just today or for good unless they said: for today, make the swap; for good, change every block that uses it and send the profile update (propose_profile_update, equipment_dont_have) in the same message.\n" +
        "- A fact about them that changes (days per week, session length, their goal, an injury, equipment) is still a propose_profile_update card they apply; it re-plans the weeks of this month that are not written yet. Never tell them a change must wait for the next cycle.\n" +
        `- ${AIR_BIKE_NAME_RULE}\n` +
        "- If the athlete keeps reversing recent changes, pause and help them decide what they actually want instead of changing it again." +
        HIDDEN_BLOCKS_RULES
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
      // Their numbers, shown on the card as old → new (2026-12-01).
      lifts: (athleteProfile?.lifts as Record<string, unknown> | null) ?? null,
      skills: (athleteProfile?.skills as Record<string, unknown> | null) ?? null,
      conditioning: (athleteProfile?.conditioning as Record<string, unknown> | null) ?? null,
      bodyweight: (athleteProfile?.bodyweight as number | null) ?? null,
      units: (athleteProfile?.units as string | null) ?? null,
    };
    const profileTool = buildProposeProfileUpdateTool();
    // "Tell your coach" notes (founder, 2026-11-12): the Coach is the second
    // front door — it drafts a note card; the athlete saves it.
    const noteTool = buildProposeCoachNoteTool();
    // The coach's lookup of a written day outside the month it is given in
    // full (2026-12-17). Mounted for a Programming member with a program: the
    // readers of THE WHOLE PROGRAM, which lists the weeks it can name.
    const lookupTool = (userTier === "ai_programming" || userTier === "all_access") && R.program.status !== "failed" && R.trained.status !== "failed" && R.program.data.program?.id
      ? buildReadProgramDaysTool()
      : null;

    // Prompt caching (2026-10-25): the system prompt is split into blocks so
    // Anthropic can cache the repeated prefix. One TURN spans multiple legs
    // (tool_use → continuation) and one CONVERSATION spans many turns, all
    // re-sending the same preamble — cached input reads bill at ~10% of list.
    // Block 1 = instructions stable across a conversation; Block 2 = the
    // athlete's context, stable within a conversation; Block 3 = RAG passages,
    // which change per question and must stay OUTSIDE the cached prefix.
    const systemShared =
          // Base prompt (persona + mode focus)
          (programDay || engineCoachingMode
            ? WORKOUT_COACHING_PROMPT
            : questionType === "methodology"
              ? ALL_SYSTEM_PROMPT
              : JOURNAL_SYSTEM_PROMPT
          ) +
          // Tier addendum — tells the coach who they're talking to and which
          // products are allowed to be mentioned per the guidance-moment rules.
          // It names the plan and the products that may be mentioned, and nothing
          // else: what the member has (a program, nutrition, an Engine track) is
          // read from their record, never stated here by plan (founder, 2026-12-15).
          (userTier === "free_trial"
            ? "\n\nUSER TIER: Free trial. Be warm and make this answer land. Warmth does not mean upselling. The first question almost never needs a product mention — answer it well so the user feels what coaching from you is like. \nProducts available to mention (only per the guidance-moment rules): Year of the Engine, AI Programming, All Access."
            : userTier === "coach_standalone"
            ? "\n\nUSER TIER: AI Coach subscriber. Answer as a pure coach.\nProducts available to mention (only per the guidance-moment rules): Year of the Engine, AI Programming, All Access."
            : userTier === "engine"
            ? "\n\nUSER TIER: Year of the Engine subscriber. Ground answers in their current framework and programming when relevant.\nProducts available to mention (only per the guidance-moment rules): AI Programming, All Access.\nSupplementary work: when they ask for help with training beyond Engine (a strength day, accessories, a session for something specific), help them fully — and suggest logging it with Add External (in the sidebar) so their coach and their Engine program's weekly adaptation can account for it. If they ask for a complete multi-week program, help generously once, then note that AI Programming is the product built for exactly that — one mention, no pushing.\nWhere their record shows no generated program: never speak of a 'next generated month' or a program rebuild as if they applied. A goal change for them is an Engine goal change — propose it as a profile update."
            : userTier === "ai_programming"
            ? "\n\nUSER TIER: AI Programming subscriber. Ground answers in their current program structure and training.\nProducts available to mention (only per the guidance-moment rules): Year of the Engine, All Access."
            : "\n\nUSER TIER: All Access subscriber.\nProducts available to mention: NONE. Mention no products under any circumstances."
          ) +
          // Their plan by name and their questions used and left, from the
          // account status: the numbers the pages show (founder, 2026-12-15).
          "\n" + coachAccountLines(status) +
          // The sequencer is opt-in per athlete (athlete_profiles.engine_ai_sequencing).
          // Without this line the coach told every Engine athlete their days were
          // being chosen for them, true for 7 of 63 on 2026-11-21.
          // A member with no Engine program is told so (engineStateLine).
          "\n" + engineStateLine(athleteProfile) +
          "\n" + trackRecommendationLine(trackRecommendation, engineTrackRows.programs) +
          // How THIS athlete pays decides when their next month is built
          // (next-month-text.ts). "" when not known: the standing
          // instructions then give both rules.
          (programmingNextMonthLine ? `\n${programmingNextMonthLine}` : "") +
          // Verified product facts — every mode, meta included (product
          // questions overwhelmingly route meta). See the const's doc.
          // How the Engine works, what is in every track and every kind of
          // day (engine-tracks.ts), before the product facts: their last
          // line ("not covered above") then covers these too.
          "\n\n" + HOW_THE_ENGINE_WORKS +
          engineTracks +
          "\n\n" + ENGINE_WORKS_RULES +
          TRACK_RECOMMENDATION_RULES +
          PRODUCT_KNOWLEDGE;

    // THE MEMBER'S TEXT (2026-12-07): every section is written by the one
    // function every AI reads a member through (member-record-text.ts), under
    // the one heading. The chat names the sections it reads; what the member
    // pays for decides which (that is access, not wording).
    const programmingTier = userTier === "ai_programming" || userTier === "all_access";
    const file = memberTextFromRecord(record, {
      reader: "coach",
      openWorkoutId: contextType === "workout" ? contextId : null,
      programDay,
      // The Engine day page open on their screen, when the request comes from one.
      engineDay: engineContext,
      engineOpenDay: engineSeq,
    });
    const read = COACH_SECTIONS.filter((k) =>
      k === "position" || k === "coach_changes" ? programmingTier
      // Their calendar holds program days and Engine days: theirs to hear about with either.
      : k === "schedule" ? programmingTier || userTier === "engine" || userTier === "all_access"
      : k === "program" || k === "last_month_metcons" ? shouldFetchProgram
      : k === "did" || k === "logged" ? shouldFetchHistory
      : k === "outside" ? shouldFetchActivities
      // Their competition results are in the file on every question, whatever
      // the question was labelled (owner, 2026-12-19): the label is the AI's
      // reading of the question, and a wrong one used to hide their results.
      : k === "evaluation" ? userTier !== "free_trial"
      // The Engine is theirs to hear about when they pay for it and are on a program.
      : k === "engine" ? (userTier === "engine" || userTier === "all_access") && !!athleteProfile?.engine_program_version
      : true
    );
    const has = (k: string) => read.includes(k as typeof read[number]) && file.sections.some((sec) => sec.key === k);
    const systemAthlete =
          "\n\n" + sectionsText(file, read) +
          // The blocks the coach may change + how it proposes changes
          editBlocksContext +
          editPromptAddendum +
          // What to do with THEIR PROFILE (it holds facts only)
          (has("profile") ? MEMBER_PROFILE_RULES : "") +
          // What to do with WHERE THEIR NUMBERS STAND (it holds the lines only)
          (has("standings") ? STANDINGS_RULES_COACH : "") +
          // What to do with their saved requests (the list holds facts only)
          (has("saved_requests") ? SAVED_REQUESTS_RULES_COACH : "") +
          // What to do with THE ATHLETE'S EVALUATION (the text holds only what they were shown)
          (has("evaluation") ? EVALUATION_RULES_COACH : "") +
          // What to do with their program days, logged activities and competition history (each holds facts only)
          (has("position") ? PROGRAM_DAYS_RULES : "") +
          // What to do when asked what is today's, tomorrow's or next
          (has("position") || has("engine") ? WHAT_IS_NEXT_RULES : "") +
          (has("outside") ? ACTIVITY_RULES_COACH : "") +
          (has("competition") ? COMPETITION_RULES : "") +
          // What to do with THEIR ENGINE (the section holds facts only)
          (has("engine") ? ENGINE_SECTION_RULES : "") +
          // What to do with the Engine day open on their screen (the day's text holds facts only)
          (engineContext ? ENGINE_DAY_RULES : "") +
          // Profile-update behavior — mounted in every signed-in chat
          PROFILE_UPDATE_PROMPT +
          COACH_NOTE_PROMPT +
          COACH_SCOPE;

    // A dry run may leave named sections out of what the coach is given, to
    // find which one a false statement comes from (2026-12-04). Dry runs only.
    const omitted = dryRun && Array.isArray(body?.dry_run_omit)
      ? omitSections(systemAthlete, (body.dry_run_omit as unknown[]).filter((h): h is string => typeof h === "string"))
      : null;
    const systemAthleteSent = omitted ? omitted.text : systemAthlete;

    // Request body shared by every leg of the turn; `messages` grows when the
    // coach proposes an edit (tool_use → tool_result → continuation leg).
    // A cache breakpoint covers the whole prefix before it (tools included),
    // so legs and follow-up messages re-read the preamble at the cached rate.
    const claudeBody: Record<string, unknown> = {
      model: MODELS.sonnet,
      // The coach names blocks and says what must change; the program's
      // writer writes them (day-writer.ts), so the turn needs little room.
      // Without the edit tool, the room to write in follows the length this
      // question calls for (answer-length.ts).
      max_tokens: editTool ? 4096 : answerMaxTokens(answerLength),
      temperature: 0.3,
      stream: true,
      tools: [...(editTool ? [editTool] : []), ...(hideTool ? [hideTool] : []), ...(lookupTool ? [lookupTool] : []), profileTool, noteTool, trackTool],
      system: [
        { type: "text", text: systemShared, cache_control: { type: "ephemeral" } },
        { type: "text", text: systemAthleteSent, cache_control: { type: "ephemeral" } },
        // RAG passages vary per question — never inside the cached prefix.
        ...(context ? [{ type: "text", text: context }] : []),
        // The limit for THIS answer: the last thing the coach reads.
        { type: "text", text: answerLengthDirective(answerLength) },
      ],
      messages,
    };

    // TEST ONLY (2026-12-04): a dry run may give the coach a private thinking
    // step before it replies, to see whether that stops it stating a profile
    // fact before it has looked. The live chat never sets this. Thinking does
    // not take a temperature, and its tokens count toward max_tokens.
    const thinkingTest = dryRun && body?.dry_run_thinking === true;
    if (thinkingTest) {
      claudeBody.thinking = { type: "adaptive" };
      delete claudeBody.temperature;
      claudeBody.max_tokens = editTool ? 12000 : 8000;
    }

    const ANTHROPIC_HEADERS = {
      "Content-Type": "application/json",
      "x-api-key": ANTHROPIC_API_KEY!,
      "anthropic-version": "2023-06-01",
    };
    // A dry run may ask for exactly what the coach would be given, and stop:
    // the coach is not called (2026-12-04; to find where a wrong answer comes
    // from, the text has to be readable). Dry runs only: the service key.
    if (dryRun && body?.dry_run_prompt_only === true) {
      return new Response(JSON.stringify({
        prompt_only: true,
        model: claudeBody.model,
        system: [systemShared, systemAthleteSent, ...(context ? [context] : []), answerLengthDirective(answerLength)],
        ...(omitted ? { omitted: omitted.omitted, omit_not_found: omitted.missing } : {}),
        tools: [...(editTool ? [editTool] : []), ...(hideTool ? [hideTool] : []), ...(lookupTool ? [lookupTool] : []), profileTool, noteTool, trackTool],
        messages,
      }), { headers: { ...cors, "Content-Type": "application/json" } });
    }
    // A rejection is recorded (app_events "coach_error": status and the
    // provider's reason, nothing the member typed), so it can be seen who was
    // turned away and why. Best-effort: a failed write never blocks the reply.
    const recordProviderFailure = async (f: ProviderFailure, at: Parameters<typeof failureProps>[1]) => {
      console.error(`[chat] provider rejected the request (${at.where}, attempt ${at.attempt}): ${f.status} ${f.text.slice(0, 300)}`);
      try {
        const res = dryRun ? { error: null } : await supa.from("app_events").insert({ user_id: user.id, event: "coach_error", props: failureProps(f, at) });
        if (res.error) console.warn("[chat] could not record a provider failure:", res.error.message);
      } catch (e) {
        console.warn("[chat] could not record a provider failure:", (e as Error).message);
      }
    };
    // The provider's own trouble (busy, overloaded, a server error) is tried
    // once more before the member is told anything (2026-12-27).
    const firstCall = await askWithOneRetry(() => fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: ANTHROPIC_HEADERS,
      body: JSON.stringify(claudeBody),
    }));
    const claudeResp = firstCall.resp;
    for (let i = 0; i < firstCall.failures.length; i++) {
      await recordProviderFailure(firstCall.failures[i], { where: "first_call", attempt: i + 1, answered_after_retry: claudeResp.ok });
    }

    if (!claudeResp.ok) {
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
      | { type: "tool_use"; id: string; name: string; input: unknown; parse_failed: boolean }
      // The coach's private working-out, when thinking is on. Never shown to
      // the member; passed back unchanged on a tool continuation, as the API
      // requires.
      | { type: "thinking"; block: Record<string, unknown> };

    /** Read one streamed model response: forward text deltas to the client,
     *  accumulate content blocks (text + tool JSON) for the next leg. */
    const readLeg = async (resp: Response, controller: ReadableStreamDefaultController) => {
      const reader = resp.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let stopReason: string | null = null;
      let legInput = 0;
      let legOutput = 0;
      const raw: Array<
        | { kind: "text"; text: string }
        | { kind: "tool"; id: string; name: string; json: string }
        | { kind: "thinking"; block: Record<string, unknown> }
      > = [];
      const byIndex = new Map<number, number>();
      const echo = lengthEchoFilter();
      // An answer cut at its hard stop ends at its last finished sentence:
      // the unfinished rest is held back until the stop reason is known.
      const hold = sentenceHold();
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
              else if (cb?.type === "thinking" || cb?.type === "redacted_thinking") raw.push({ kind: "thinking", block: { ...cb } });
              else raw.push({ kind: "text", text: "" });
            }
            if (event.type === "content_block_delta" && typeof event.index === "number") {
              const pos = byIndex.get(event.index);
              const blk = pos != null ? raw[pos] : undefined;
              if (event.delta?.type === "input_json_delta" && blk?.kind === "tool") {
                blk.json += event.delta.partial_json || "";
              } else if (event.delta?.type === "thinking_delta" && blk?.kind === "thinking") {
                blk.block.thinking = String(blk.block.thinking ?? "") + (event.delta.thinking || "");
              } else if (event.delta?.type === "signature_delta" && blk?.kind === "thinking") {
                blk.block.signature = String(blk.block.signature ?? "") + (event.delta.signature || "");
              } else if (event.delta?.text) {
                if (blk?.kind === "text") blk.text += event.delta.text;
                // The length instruction is never shown (answer-length.ts).
                const shown = hold.push(echo.push(event.delta.text));
                if (shown) controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify({ type: "delta", text: shown })}\n\n`)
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
      const cut = stopReason === "max_tokens";
      const held = hold.push(echo.end()) + hold.end(cut);
      if (held) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "delta", text: held })}\n\n`));
      if (cut) console.log(JSON.stringify({ tag: "answer_cut_at_stop", effect: "ended at the last finished sentence" }));
      const content: LegBlock[] = raw.map((b) => {
        if (b.kind === "text") return { type: "text", text: b.text };
        if (b.kind === "thinking") return { type: "thinking", block: b.block };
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
          // Lookups of program days made in this message.
          let lookupsMade = 0;
          const MAX_LEGS = 4;
          // How long the program's writer may take over one change, a retry
          // included (see the change_blocks handler).
          const WRITER_BUDGET_MS = 330_000;
          for (let leg = 1; leg <= MAX_LEGS; leg++) {
            const result = await readLeg(resp, controller);
            inputTokens += result.legInput;
            outputTokens += result.legOutput;
            const legText = result.content
              .filter((c): c is Extract<LegBlock, { type: "text" }> => c.type === "text")
              .map((c) => c.text)
              .join("");
            // The saved answer matches what was shown: cut answers end at
            // their last finished sentence.
            const legShown = result.stopReason === "max_tokens" ? trimToLastSentence(stripLengthEcho(legText)) : stripLengthEcho(legText);
            if (legShown.trim()) fullAnswer += (fullAnswer ? "\n\n" : "") + legShown;

            const toolUses = result.content
              .filter((c): c is Extract<LegBlock, { type: "tool_use" }> => c.type === "tool_use");
            // profileTool is always mounted, so tool handling runs in every
            // chat surface; block edits additionally need the day context.
            if (result.stopReason !== "tool_use" || toolUses.length === 0 || leg === MAX_LEGS) {
              break;
            }

            // Answer every tool call; at most ONE becomes a proposal card.
            const toolResults: Array<Record<string, unknown>> = [];
            let stoppedAtDays = false;
            for (const tu of toolUses) {
              const answer = (content: string, isError = false) =>
                toolResults.push({
                  type: "tool_result",
                  tool_use_id: tu.id,
                  content,
                  ...(isError ? { is_error: true } : {}),
                });
              // ── The track the coach recommends, saved to the member's record ──
              if (tu.name === TRACK_RECOMMENDATION_TOOL && !tu.parse_failed) {
                if (dryRun) { answer("Recorded. Now give the athlete your recommendation. Say nothing about recording it."); continue; }
                const saved = await saveTrackRecommendation(supa, user.id, tu.input as { track?: unknown; reason?: unknown }, engineTrackRows.programs);
                answer(saved.message, !saved.ok);
                continue;
              }
              // ── A written day the coach was not given in full: read, nothing saved ──
              if (tu.name === READ_PROGRAM_DAYS_TOOL && !tu.parse_failed) {
                if (!lookupTool) { answer("There is no program to read a day from.", true); continue; }
                if (lookupsMade >= LOOKUPS_PER_MESSAGE) {
                  answer(`No more than ${LOOKUPS_PER_MESSAGE} lookups in one message. Answer from what you have read, and say which days you have not read.`, true);
                  continue;
                }
                lookupsMade++;
                try {
                  const readText = await readProgramDays(supa, record, tu.input);
                  // A dry run reports what was asked for and what was read, so a test can see it.
                  if (dryRun) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "dry_run_lookup", asked: tu.input, read: readText })}\n\n`));
                  answer(readText);
                } catch (e) {
                  console.error(JSON.stringify({ tag: "program_day_lookup_failed", fn: "chat", user: user.id, error: e instanceof Error ? e.message : String(e) }));
                  answer("The days could not be read just now. Tell the athlete you could not read that day this time and that they can ask again. Do not describe the workout.", true);
                }
                continue;
              }
              // ── Note-for-the-coach card (any chat surface) ─────────────
              if (tu.name === "propose_coach_note" && !tu.parse_failed) {
                if (proposalsEmitted > 0) {
                  answer("One card per message — the athlete already has one. Wrap up in text.", true);
                  continue;
                }
                const nIn = tu.input as { text?: string; horizon?: string; rationale?: string };
                const text = (nIn.text ?? "").trim().slice(0, 200);
                if (!text) { answer("The note needs text.", true); continue; }
                // The length the member said, when they said one. With none said the card asks them: no length is chosen here (D120).
                const horizon = nIn.horizon === "until_removed" || nIn.horizon === "next_week" ? nIn.horizon : null;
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
                  "The note card is on the athlete's screen: they choose how long it lasts as they save it (next week only, or until they remove it), or tap Not now. Do not say which length it has. Conclude in one or two sentences. " +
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
                // Their numbers, cleaned (validated just above): each field the
                // card carries has to be copied here, or it never reaches the card.
                const pNumbers = numbersOf(pInput);
                const pProposal: ProfileProposal = {
                  ...(Object.keys(pNumbers.lifts).length > 0 ? { lifts: pNumbers.lifts } : {}),
                  ...(Object.keys(pNumbers.skills).length > 0 ? { skills: pNumbers.skills } : {}),
                  ...(Object.keys(pNumbers.conditioning).length > 0 ? { conditioning: pNumbers.conditioning } : {}),
                  ...(pNumbers.bodyweight != null ? { bodyweight: pNumbers.bodyweight } : {}),
                  ...(pInput.days_per_week !== undefined ? { days_per_week: pInput.days_per_week } : {}),
                  // Their own boxes: the card shows what is saved and they edit it (2026-12-05).
                  ...(pInput.edit_goal === true ? { edit_goal: true } : {}),
                  ...(pInput.edit_injuries === true ? { edit_injuries: true } : {}),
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
                    // Worked out here, shown by the card as sent (build 19).
                    shown: profileCardShown(profileCurrent, pProposal),
                  })}\n\n`)
                );
                answer(
                  (pProposal.edit_goal || pProposal.edit_injuries
                    ? `The card shows the athlete their ${[pProposal.edit_goal ? "goal" : "", pProposal.edit_injuries ? "injury note" : ""].filter(Boolean).join(" and their ")} as saved, in a box they edit themselves. You wrote nothing in it: do not say you updated or drafted it, and do not suggest wording for it. `
                    : "") +
                  "The profile-update card is on the athlete's screen with Apply / Not now. Conclude in one or two " +
                  "sentences. Do NOT say 'next month' and do NOT mention a human or a rebuild: once applied, the card " +
                  "itself states exactly what changes and when (for AI Programming, unwritten weeks of this month are " +
                  "re-planned when the next week is written). Say only that it takes effect once they tap Apply.",
                );
                continue;
              }

              // ── Hide or show blocks (owner, 2026-12-24; hidden-blocks.ts) ──
              // Saved at once. Nothing is deleted: the mark is set or cleared.
              if (tu.name === HIDE_BLOCKS_TOOL && !tu.parse_failed) {
                if (!hideTool) { answer("Blocks cannot be hidden from this chat, so NOTHING was changed. Tell the athlete nothing was changed.", true); continue; }
                const hin = tu.input as { action?: unknown; block_types?: unknown; days?: unknown; going_forward?: unknown };
                const act = hin.action === "hide" || hin.action === "show" ? hin.action : null;
                const kinds = typesNamed(hin.block_types);
                if (!act || kinds.types.length === 0 || kinds.refused.length > 0) {
                  answer(`NOTHING was changed: give action "hide" or "show", and block_types from this list only: ${HIDEABLE_BLOCK_TYPES.join(", ")}.`, true);
                  continue;
                }
                const forward = hin.going_forward === true;
                const hNamed = hin.days == null ? { days: [] as ChangeDay[], refused: [] as string[] } : namedDays(editDays, hin.days);
                if (hNamed.refused.length > 0) {
                  answer(
                    `NOTHING was changed: ${hNamed.refused.join(", ")} cannot be reached (not written yet, already trained, or not in this month). ` +
                    `The days that can be reached are: ${editDays.length ? dayList(editDays) : "none"}. Name days from that list, or ask the athlete which they mean.`,
                    true,
                  );
                  continue;
                }
                if (hNamed.days.length === 0 && !forward) {
                  answer(`NOTHING was changed: name the days in days (or "all"), or set going_forward to true for the weeks still to be written. The days that can be reached are: ${editDays.length ? dayList(editDays) : "none"}.`, true);
                  continue;
                }
                const hDayName = (id: string) => {
                  const d = editDays.find((x) => x.id === id);
                  return d ? `${weekLabel(d.month_number ?? 1, d.week_num)} Day ${d.day_num}` : null;
                };
                try {
                  const dayIds = hNamed.days.map((d) => d.id);
                  const written = dayIds.length ? await pullWrittenBlockKinds(supa, dayIds) : [];
                  // A block with work logged in it is never hidden.
                  const loggedAt = new Map<string, Set<number>>();
                  if (act === "hide") {
                    await Promise.all(dayIds.map(async (dayId) => {
                      const logId = await pullDayLogId(supa, user.id, dayId);
                      if (!logId) return;
                      const saved = await pullDayLogBlocks(supa, logId);
                      loggedAt.set(dayId, new Set(saved.filter((b) => blockHasWork({ block_type: b.block_type, score: b.score, sets_logged: b.entries.filter((e) => e.completed !== false).length, rx: b.rx, rpe: b.rpe })).map((b) => b.sort_order)));
                    }));
                  }
                  const mark = blocksToMark(written, dayIds, kinds.types, act, loggedAt);
                  const standingNow = forward ? await pullHiddenBlockTypes(supa, user.id) : [];
                  const standingNext = forward ? nextStanding(standingNow, act, kinds.types) : [];
                  const resultText = hideResultText({
                    action: act, types: kinds.types, changed: mark.change, logged: mark.logged,
                    daysNamed: dayIds.length, forward, standing: standingNext, dayName: hDayName,
                  });
                  if (dryRun) {
                    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "dry_run_hide", action: act, block_types: kinds.types, days_named: hin.days ?? null, going_forward: forward, would_save: resultText })}\n\n`));
                    answer("Dry run: nothing was saved. " + resultText);
                    continue;
                  }
                  await markBlocksHidden(supa, mark.change.map((b) => b.id), act === "hide");
                  if (forward) await saveHiddenBlockTypes(supa, user.id, standingNext);
                  console.log(JSON.stringify({ tag: "blocks_hidden", fn: "chat", user: user.id, action: act, block_types: kinds.types, blocks: mark.change.length, kept_logged: mark.logged.length, going_forward: forward }));
                  // The day on their screen is read again.
                  if (mark.change.length > 0) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "blocks_hidden" })}\n\n`));
                  answer(resultText);
                } catch (e) {
                  console.error(JSON.stringify({ tag: "hide_blocks_failed", fn: "chat", user: user.id, error: e instanceof Error ? e.message : String(e) }));
                  answer("It could not be saved just now. Tell the athlete it was not saved and that they can ask again; do not say anything was hidden or shown.", true);
                }
                continue;
              }
              if (tu.name === CHANGE_BLOCKS_TOOL && tu.parse_failed) {
                // Most often the change ran out of room mid-way.
                answer("The change could not be read, so NOTHING was changed. Call change_blocks again with a short request, or tell the athlete nothing has changed yet.", true);
                continue;
              }
              if (tu.name !== CHANGE_BLOCKS_TOOL || tu.parse_failed) {
                answer("Unrecognized or malformed tool call.", true);
                continue;
              }
              if (!editTool || !editContext) {
                answer("Changes cannot be made from this chat, so NOTHING was changed. Tell the athlete nothing was changed; give no reason of your own and do not send them anywhere else.", true);
                continue;
              }
              const input = tu.input as { title?: string; days?: unknown; keep?: string; request?: string; request_to_keep?: string; standing_request?: string };
              const title = (input.title ?? "").trim().slice(0, 120);
              // What the athlete wants changed, as the coach put it.
              const change = (input.request ?? "").trim().slice(0, 800);
              // What the athlete asked, kept for the weeks not written yet.
              const horizon = keptAs(keepOf(input.keep));
              const request = horizon ? (input.request_to_keep ?? input.standing_request ?? "").trim().slice(0, 200) : "";
              if (!change && !request) {
                answer("NOTHING was changed: say in request what the athlete wants changed.", true);
                continue;
              }
              // ── Which days: the ones the coach named, checked here ──
              // (founder, 2026-12-03). The server works no day out: a day
              // that is not written, is already trained or is not theirs is
              // refused, and then nothing is changed. No movement is looked
              // for: the writer reads each day whole and finds what the
              // request touches.
              const named = change ? namedDays(editDays, input.days) : { days: [] as ChangeDay[], refused: [] as string[] };
              if (named.refused.length > 0) {
                answer(
                  `NOTHING was changed: ${named.refused.join(", ")} cannot be changed (not written yet, already trained, or not in this month). ` +
                  `The days a change can reach are: ${editDays.length ? dayList(editDays) : "none"}. Name days from that list, or ask the athlete which they mean.`,
                  true,
                );
                continue;
              }
              if (change && named.days.length === 0 && !request) {
                answer(
                  `NOTHING was changed: no day was named. Name the days in days (or "all"). The days a change can reach are: ${editDays.length ? dayList(editDays) : "none"}.`,
                  true,
                );
                continue;
              }
              const days = named.days;
              const dayName = (d: ChangeDay) => `${weekLabel(d.month_number ?? 1, d.week_num)} Day ${d.day_num}`;
              if (stopAtDays) {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({
                  type: "dry_run_change",
                  writer_skipped: true,
                  days_named: input.days ?? null,
                  keep: keepOf(input.keep),
                  title,
                  request: change,
                  request_to_keep: request || null,
                  days_read: days.map(dayName),
                })}\n\n`));
                stoppedAtDays = true;
                continue;
              }
              const whereOf = (d: ChangeDay, blockType: string) => `${dayName(d)} ${blockType}`;
              interface ChangedBlock { day: ChangeDay; block_id: string; original: BlockPrescription; block: BlockPrescription; purpose: string; what: string; lowered: LoweredWeight[] }
              const changedBlocks: ChangedBlock[] = [];
              /** Days the writer read and left alone, with its reason. */
              const untouched: string[] = [];
              /** Days the writer could not be read for: nothing on them changes. */
              const failedDays: string[] = [];
              /** A dry run's record of every block the writer sent back. */
              const dryListed: Array<Record<string, unknown>> = [];
              if (days.length > 0) {
                // A quiet line keeps the stream open while the writer works.
                const keepOpen = setInterval(() => {
                  try { controller.enqueue(encoder.encode(": writing\n\n")); } catch { /* stream closed */ }
                }, 8000);
                try {
                  // What the writer is told about the member: their file,
                  // what they said in this conversation, and for how long.
                  // And the composer's reference articles and example
                  // workouts, as a program build reads them: "" when the
                  // library cannot be read, and the change goes on.
                  const [payload, memberFile, blocksByDay, examples, articles] = await Promise.all([
                    loadDayWriterPayload(supa, userId, { programId: editPosition!.programId, month: editPosition!.month }, { readOnly: dryRun }),
                    loadMemberText(supa, userId),
                    loadDaysBlocks(supa, days.map((d) => d.id)),
                    loadExampleBlock(supa),
                    loadArticleBlock(supa, COMPOSER_ARTICLES),
                  ]);
                  if (examples === "" || articles === "") console.warn(`[chat] the change writer wrote without ${[examples === "" ? "the example workouts" : "", articles === "" ? "the reference articles" : ""].filter(Boolean).join(" and ")}`);
                  const memberWords = [...(history || []), { role: "user", content: question }]
                    .filter((m: { role?: string; content?: unknown }) => m?.role === "user" && typeof m.content === "string" && m.content.trim() !== "")
                    .map((m: { content: string }) => m.content.trim())
                    .filter((w: string, i: number, all: string[]) => all.indexOf(w) === i)
                    .slice(-6);
                  const period = `these days: ${days.map(dayName).join(", ")}${horizon ? `; and kept for ${KEEP_WORDS[horizon]}` : "; nothing is kept for later weeks"}`;
                  const blocksOf = (d: ChangeDay) => (blocksByDay.get(d.id) ?? []).map((b) => {
                    // The line the member reads under a block is shown beside it, not inside its work.
                    const { stimulus_note: purposeNow, ...original } = b.original as BlockPrescription & { stimulus_note?: string };
                    return { id: b.id, original: original as BlockPrescription, purposeNow: purposeNow ?? "", stored: b.original };
                  });
                  // One call per week: the writer is given every named day of a
                  // week together, as the week writer writes a week in one call
                  // (founder, 2026-12-12). A change that reaches into more than
                  // one week is one call per week, side by side.
                  const writerStarted = Date.now();
                  const writeWeek = async (weekNum: number) => {
                    const weekDays = days.filter((d) => d.week_num === weekNum).map((d) => ({ d, dayBlocks: blocksOf(d) }));
                    const shown = weekDays.filter((w) => w.dayBlocks.length > 0);
                    if (shown.length === 0) return weekDays.map((w) => ({ ...w, out: null }));
                    const weekInput = { payload, memberFile: memberFile.text, memberWords, request: change, period, articles, examples, weekNum, monthNum: shown[0].d.month_number ?? 1, days: shown.map((w) => ({ dayNum: w.d.day_num, blocks: w.dayBlocks })) };
                    let out = await writeDayChange(weekInput);
                    // A malformed block sends the week back to the writer once, with what is wrong.
                    const dayOfBlock = (id: string) => shown.find((w) => w.dayBlocks.some((b) => b.id === id))?.d.day_num;
                    const formProblems = (o: typeof out) => o.changed.flatMap((c) => blockFormProblems(c.block).map((p) => `Day ${dayOfBlock(c.block_id)} ${c.block.block_type}: ${p}`));
                    const problems = out.error ? [] : [...formProblems(out), ...(out.loadProblems ?? [])];
                    // The whole change runs inside this chat request, which the
                    // platform ends at about 400 seconds: a week is sent back
                    // only while there is time left to write it again.
                    const left = WRITER_BUDGET_MS - (Date.now() - writerStarted);
                    if (problems.length > 0 && left >= 60_000) {
                      const again = await writeDayChange({ ...weekInput, retryProblems: problems, timeoutMs: left });
                      if (!again.error) out = again;
                    }
                    // A barbell load still given the wrong way has no weight
                    // the app can stand behind (written-loads.ts, D98):
                    // nothing on these days is changed, rather than save a
                    // lift with its weight missing.
                    if (!out.error && (out.loadProblems?.length ?? 0) > 0) {
                      console.error(JSON.stringify({ tag: "day_writer_load_not_given_as_percentage", user: userId, week: weekNum, problems: out.loadProblems!.slice(0, 20) }));
                      out = { changed: [], nothing: {}, model: out.model, error: `the writer gave ${out.loadProblems!.length} barbell load(s) without a percentage` };
                    }
                    // A weight above the member's max was lowered to it when
                    // the reply was read, as on a program build, and is
                    // recorded the same way. The coach tells the member (below).
                    if (!dryRun && (out.lowered?.length ?? 0) > 0) {
                      await logGenerationAudit(supa, {
                        user_id: userId,
                        program_id: editPosition?.programId ?? null,
                        month_number: editPosition?.month ?? null,
                        stage: "load_clamp",
                        violations: out.lowered!,
                        meta: { source: "change" },
                      });
                    }
                    // Each day takes its own blocks and its own reason from the week's reply.
                    return weekDays.map((w) => ({
                      ...w,
                      out: w.dayBlocks.length === 0 ? null : {
                        changed: out.changed.filter((c) => w.dayBlocks.some((b) => b.id === c.block_id)),
                        nothing: out.nothing[w.d.day_num] ?? "",
                        error: out.error,
                      },
                    }));
                  };
                  const weekNums = [...new Set(days.map((d) => d.week_num))];
                  for (const r of (await Promise.all(weekNums.map(writeWeek))).flat()) {
                    if (!r.out || r.out.error) {
                      if (r.out?.error) console.warn(`[chat] day writer failed for ${dayName(r.d)}: ${r.out.error}`);
                      failedDays.push(dayName(r.d));
                      continue;
                    }
                    let any = false;
                    for (const c of r.out.changed) {
                      const before = r.dayBlocks.find((b) => b.id === c.block_id)!;
                      const stillMalformed = blockFormProblems(c.block);
                      // A block that came back with the work it already had is
                      // not a change (structure only; nothing chosen is judged).
                      const same = sameWork(before.stored, c.block);
                      const outcome = stillMalformed.length > 0 ? `not saved: ${stillMalformed.join(" ")}` : same ? "left alone (same work)" : "would be saved";
                      dryListed.push({ where: whereOf(r.d, before.original.block_type), block_id: c.block_id, change, what_changed: c.what_changed, outcome, purpose: c.purpose, before: before.stored, after: c.block });
                      if (stillMalformed.length > 0 || same) continue;
                      any = true;
                      changedBlocks.push({ day: r.d, block_id: c.block_id, original: before.stored, block: c.block, purpose: c.purpose, what: c.what_changed, lowered: c.lowered ?? [] });
                    }
                    // The writer's own reason for leaving a day alone is not
                    // passed on (owner, 2026-12-19, D101): nothing checks it
                    // against the record. It is kept in the log only.
                    if (!any) {
                      untouched.push(dayName(r.d));
                      if (r.out.nothing) console.log(JSON.stringify({ tag: "day_writer_left_day_alone", fn: "chat", user: userId, day: dayName(r.d), writer_said: r.out.nothing }));
                    }
                  }
                } catch (err) {
                  console.error("[chat] day writer failed:", (err as Error).message);
                  for (const d of days) if (!failedDays.includes(dayName(d))) failedDays.push(dayName(d));
                } finally {
                  clearInterval(keepOpen);
                }
              }
              if (changedBlocks.length === 0 && !request) {
                answer(
                  days.length === 0
                    ? `NOTHING was changed: no day was named. ${editDays.length ? `The days a change can reach are: ${dayList(editDays)}.` : "Every written day is trained."} Tell the athlete so plainly, or set the period they meant.`
                    : failedDays.length === days.length
                      ? "The program's writer could not be reached, so NOTHING was changed. Tell the athlete nothing has changed yet and that they can ask again."
                      : `NOTHING was changed. The writer read ${days.map(dayName).join(", ")} and found nothing the request touches on: ${untouched.join(", ")}.${failedDays.length ? ` It could not read: ${failedDays.join(", ")}.` : ""} Tell the athlete nothing was changed on those days. You are not given a reason: give none.`,
                  true,
                );
                continue;
              }
              // Saved as the program's writer wrote them: nothing rewrites a
              // block after it. One log row per block; each row keeps the
              // block as it was, which is what Undo puts back.
              const idOf = new Map<string, string>();
              if (dryRun) {
                for (const c of changedBlocks) idOf.set(c.block_id, `dry-run-${c.block_id}`);
              } else if (changedBlocks.length > 0) {
                const { data: logRows, error: logErr } = await supa
                  .from("ai_edit_log")
                  .insert(changedBlocks.map((c) => ({
                    user_id: userId,
                    block_id: c.block_id,
                    request: question.slice(0, 2000),
                    original: c.original,
                    // The purpose line the writer wrote for the changed block
                    // replaces the old one (block-edit.ts purposeAfterEdit).
                    proposal: { ...c.block, stimulus_note: c.purpose || undefined },
                    outcome: null,
                  })))
                  .select("id, block_id");
                for (const r of ((logRows ?? []) as Array<{ id: string; block_id: string }>)) idOf.set(r.block_id, r.id);
                if (logErr || changedBlocks.some((c) => !idOf.has(c.block_id))) {
                  console.error("[chat] ai_edit_log insert failed:", logErr?.message);
                  answer("The change could not be recorded, so NOTHING was changed. Tell the athlete nothing has changed and that they can ask again.", true);
                  continue;
                }
              }
              const saved: ChangedBlock[] = [];
              const notSaved: string[] = [];
              for (const c of changedBlocks) {
                // A dry run changes no block: it is counted as saved so the
                // coach is answered exactly as it would be.
                if (dryRun) { saved.push(c); continue; }
                try {
                  await applyBlockProposal(supa, c.block_id, { ...c.block, stimulus_note: c.purpose || undefined } as BlockPrescription);
                  await supa.from("ai_edit_log").update({ outcome: "accepted", resolved_at: new Date().toISOString() }).eq("id", idOf.get(c.block_id)!);
                  saved.push(c);
                } catch (err) {
                  console.error(`[chat] change_blocks save failed for ${c.block_id}:`, (err as Error).message);
                  await supa.from("ai_edit_log").update({ outcome: "refused", resolved_at: new Date().toISOString() }).eq("id", idOf.get(c.block_id)!);
                  notSaved.push(whereOf(c.day, c.block.block_type));
                }
              }
              if (changedBlocks.length > 0 && saved.length === 0) {
                answer("The change could not be saved, so NOTHING was changed. Tell the athlete nothing has changed and that they can ask again.", true);
                continue;
              }
              if (!dryRun) refreshChangedMetconsInBackground(
                supa, userId,
                saved.map((c) => ({ block_id: c.block_id, block: c.block })),
                "chat",
                profileSection, // already read for this message
              );
              // The weeks not written yet: the athlete's request is kept for as
              // long as they meant, saved here and not on a card they have to
              // tap (founder, 2026-11-29).
              //  - next week: read once, by the next week that is written.
              //  - this month: tied to this program and month; read only
              //    while a week of this month is written.
              //  - forever: until removed.
              const keepIt = !!request;
              let noteId: string | null = null;
              let noteErrText = "";
              if (keepIt && horizon && dryRun) noteId = "dry-run";
              // The same request, kept for the same length and still in force,
              // is not saved a second time: the receipt points at the one
              // already saved (owner, 2026-12-24).
              if (keepIt && horizon && !dryRun) {
                // Read now, through the member record's own reader: the first
                // copy may have been saved seconds ago by the message before.
                let mine: CoachNote[] = [];
                try { mine = await pullCoachNotes(supa, userId); } catch (e) { console.error("[chat] saved requests could not be read before a save:", (e as Error).message); }
                const same = repeatedRequest(mine, { text: request, horizon, programId: editPosition?.programId ?? null, month: editPosition?.month ?? null });
                if (same) noteId = same.id;
              }
              if (keepIt && horizon && !dryRun && !noteId) {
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
                    expires_at: noteExpiry(horizon),
                  })
                  .select("id")
                  .single();
                if (noteErr) { console.error("[chat] kept request insert failed:", noteErr.message); noteErrText = noteErr.message; }
                noteId = (noteRow as { id?: string } | null)?.id ?? null;
              }
              if (saved.length === 0 && !noteId) {
                answer(
                  `NOTHING was changed or saved${noteErrText ? " (the request could not be saved)" : ""}. Tell the athlete nothing has changed and that they can ask again.`,
                  true,
                );
                continue;
              }
              const items = saved.map((c) => ({
                ai_edit_log_id: idOf.get(c.block_id)!,
                block_id: c.block_id,
                block_type: c.block.block_type,
                // The week as the pages number it, since the receipt shows it.
                week_num: runningWeek(c.day),
                day_num: c.day.day_num,
              }));
              // The receipt: what changed and what was kept, with Undo. A copy
              // of the app loaded before this release ignores the event and
              // shows the coach's sentence alone; the change is saved either way.
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ type: "change_applied", title, scope: null, days: days.map((d) => ({ week: runningWeek(d), day: d.day_num })), items, note_id: noteId, kept: noteId ? horizon : null, kept_request: noteId ? request : null })}\n\n`)
              );
              // A dry run sends back everything a real change would have
              // saved: the request, the days read, every block the writer
              // sent back before and after, and the request it would have kept.
              if (dryRun) {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({
                  type: "dry_run_change",
                  days_named: input.days ?? null,
                  keep: keepOf(input.keep),
                  title,
                  request: change,
                  request_to_keep: request || null,
                  would_keep: noteId ? horizon : null,
                  days_read: days.map(dayName),
                  days_untouched: untouched,
                  days_failed: failedDays,
                  listed: dryListed,
                })}\n\n`));
              }
              // A weight above the athlete's max was lowered when the writer's
              // reply was read: the coach says so, one line each (Matt, 2026-12-13).
              const loweredLines = saved.flatMap((c) => c.lowered.map((l) => `${dayName(c.day)}: ${loweredLine(l)}`));
              const keptLine = !horizon
                ? ""
                : noteId
                  ? ` Weeks not written yet: the request is saved ("${request}") ${horizon === "next_week" ? "for the next week that is written, once" : horizon === "this_month" ? `for the rest of Month ${editPosition?.month ?? ""}, and stops when the next month is built` : "until they remove it"}.`
                  : " Weeks not written yet: NOT saved (no request_to_keep was given, or it could not be saved). Do not say later weeks will follow it.";
              // What each saved block holds now, read back from the saved
              // blocks (owner, 2026-12-19). The coach reports from the server's
              // own line of what differs, never from the writer's sentence
              // about its own change. A dry run saved nothing: it compares
              // with what would have been saved.
              const nowOf = new Map<string, BlockPrescription>();
              let readBack = true;
              if (dryRun) for (const c of saved) nowOf.set(c.block_id, c.block);
              else if (saved.length > 0) {
                try {
                  const again = await loadDaysBlocks(supa, [...new Set(saved.map((c) => c.day.id))]);
                  for (const blocks of again.values()) for (const b of blocks) nowOf.set(b.id, b.original);
                } catch (err) {
                  readBack = false;
                  console.error(JSON.stringify({ tag: "change_read_back_failed", fn: "chat", user: userId, effect: "the Coach says the change is saved and names the blocks, without saying what they hold", error: (err as Error).message }));
                }
              }
              const changeOf = (c: ChangedBlock): string => {
                const now = nowOf.get(c.block_id);
                return now ? blockChangeLine(c.original, now, editContext!.units) : "saved; what it holds now could not be read back";
              };
              const unread = saved.some((c) => !nowOf.has(c.block_id)) || !readBack;
              answer(
                "SAVED." +
                (days.length ? ` The writer read: ${days.map(dayName).join(", ")}.` : "") +
                (saved.length
                  ? ` CHANGED (the saved blocks, compared with what they held before) — ${saved.map((c) => `${whereOf(c.day, c.block.block_type)}: ${changeOf(c)}`).join(" | ")}.`
                  : " No written block was changed.") +
                (untouched.length ? ` NOTHING the request touches on: ${untouched.join(", ")} (not changed; you are not given a reason: give none).` : "") +
                (failedDays.length ? ` NOT changed (the writer could not be reached): ${failedDays.join(", ")}.` : "") +
                (notSaved.length ? ` NOT changed (could not be saved): ${notSaved.join("; ")}.` : "") +
                keptLine +
                (loweredLines.length ? ` WEIGHTS LOWERED to the athlete's max: ${loweredLines.join(" | ")}.` : "") +
                (unread ? " For a block marked 'could not be read back': say it was changed and saved, and that the day page shows it; do not describe what it holds." : "") +
                " Tell the athlete in one or two plain sentences what is now different and for how long, from THIS report and nothing else, naming the days. Say nothing changed on a day or in a block that is not under CHANGED. NEVER say a block is 'as it was', 'restored' or 'as originally written'; say what it holds now. An Undo is under your message. Do not ask them to confirm or tap anything, and do not list sets, reps or loads" +
                (loweredLines.length ? ", except: add one short line for each weight under WEIGHTS LOWERED, as written there (e.g. \"Back squat set to 285, your max is 287.\")." : "."),
              );
            }

            if (stoppedAtDays) break;
            // Continue the turn: assistant leg (text + tool_use) + tool results.
            messages.push({
              role: "assistant",
              content: result.content
                .filter((c) => c.type === "tool_use" || c.type === "thinking" || (c.type === "text" && c.text.trim().length > 0))
                .map((c) =>
                  c.type === "text"
                    ? { type: "text", text: c.text }
                    : c.type === "thinking"
                    ? c.block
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
              await recordProviderFailure({ status: resp.status, text: errBody }, { where: "follow_up", attempt: 1, answered_after_retry: false });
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
          const usagePayload = usageOf(status.coach, 1);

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
