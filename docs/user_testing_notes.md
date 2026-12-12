# User testing notes

Member-perspective walkthrough of the app in a real browser at phone size
(iPhone 13 viewport, Chromium), run against the live backend from a local dev
build. Scope for this block: programming and Engine.

Severity: **Broken** (member is blocked or data is lost), **Confusing** (member
can continue but is misled or has to guess), **Polish**.

Status: findings only. No fix is made until agreed.

## Test accounts

| Account | State | Used for |
|---|---|---|
| `machinetest@test.com` | Created fresh 2026-12-10, all five features granted | First-run pass |
| `walkthrough.allaccess@example.com` | Past tester, has profile and program | Not used yet |

Persona for the first-run pass: male, 34, 70 in, 185 lb, intermediate. Enters
most lifts, some skills, three conditioning numbers, skips the rest.

## Pass 1 — first run (2026-12-11)

### Home, before any profile

Works well. The "Your program is paid for — let's build it" card states the
three steps and the time needed, and "Start my profile" lands on the profile.

- **P1-01 · Polish · Install banner covers the page until dismissed.** The
  "Install GAINS" banner sits over the lower third of every screen, hiding the
  bottom of the home card and the Step 2 header on the profile. Dismissing with
  the X works and stays dismissed after reload.

### Profile step 1 — Basics

- **P1-02 · Confusing · "Save Basics" with nothing entered does nothing.**
  Tapping it on an empty form gives no message and no change. A member can't
  tell whether the tap registered or what is missing.
- **P1-03 · Polish · After saving, step 1 stays open and step 2 stays closed.**
  The button turns to "Saved ✓" and the banner says "One step left", but the
  member has to scroll past the open step 1 and tap step 2 themselves.

### Profile step 2 — Your Numbers

- **P1-04 · Broken · A mistyped time is thrown away with no message.** Entered
  `710` for the 1 Mile Run (meaning 7:10). The field gets a red outline but no
  text saying what is wrong. Tapping "Section complete" showed "Saved ✓" with
  `710` still in the field. Nothing was stored for the mile, and after reload
  the field is empty. The member believes the number is in their profile and it
  is not, so the evaluation and program are built without it.
- **P1-05 · Polish · The "Save work in progress" pill covers the field being
  filled in.** It floats over the lower rows of the form (it sat on top of
  "1 Min Cals" while that was the field in use). Corrected 2026-12-11: an
  earlier version of this note said the pill did not exist. It appears once
  something has been typed; the help text that names it is visible before that.
- **P1-06 · Polish · Time fields open the letter keyboard.** The MM:SS fields
  are plain text inputs with no numeric hint, so a phone shows the full
  alphabet keyboard for entering `7:10`. The example text in those fields is
  also cut off by the field width ("e.g. 22", "e.g. 3:").

### Free evaluation

Ran in well under a minute when left alone on the page.

- **P1-07 · Confusing · Leaving during the evaluation shows "used", with
  nothing to see and the next step locked.** Tapped "Run Evaluation", left the
  page about 25 seconds in (as a member does when the phone locks or they
  switch apps), and came back. The profile showed "FREE AI EVALUATION · USED —
  You've used your free evaluation", no link to any evaluation, step 3 still
  reading "Run your evaluation first", and Generate Program locked. It looks
  like the free evaluation was spent and lost. A few minutes later, after
  another reload, it had changed to "Your evaluation is ready" and step 3 was
  open. There is no "still running" state and the page does not update itself.

- **P1-08 · Polish · The evaluation ends with no next step.** "View
  Evaluation" scrolls to the evaluation at the bottom of the profile, under a
  heading "AI Evaluation History — Past AI evaluations grouped by month". After
  the last recommendation there is nothing pointing on to step 3; the member
  has to scroll back up and find it. The evaluation itself read well: specific,
  used the entered numbers correctly, and named the skipped tests.

### Profile step 3 — Make it Personal

The intro and the three sections are clear. Entering 9 training days gives a
plain message ("Enter a whole number from 2 to 6").

- **P1-09 · Confusing · Saving an empty required field gives no message.**
  With days per week blank, "Save" does nothing visible. With the required goal
  blank, "Save" closes the Goals section with no tick and no message. In both
  cases the member isn't told what is missing.

### Generate Program

- **P1-10 · Broken · Program generation fails for a new member.** After about
  90 seconds of "Generating..." the page shows "Generation not completed. Tap
  Generate to try again. Our team has been notified." No program is created.
  The error from the backend is `recordWithMonthPlan is not defined`.
  Cause: `supabase/functions/generate-program-v3/index.ts` calls
  `recordWithMonthPlan` (line 111) but imports only `memberTextFromRecord` from
  `_shared/member-record-text.ts` (line 62). Introduced by #1084, merged
  2026-12-09 16:48 EST; the same code is on `main`. Both places that plan a
  month go through this call, so every program build that plans a month fails
  the same way, not only this account. A scan of all backend functions found no
  other name used without an import. The pre-merge checks cover `src/` only, so
  nothing caught it.
- **P1-11 · Confusing · "No — I'm ready" does not start generation.** The first
  tap on Generate opens "Anything else you want to tell us? … Last call before
  it runs." Tapping "No — I'm ready" only closes that card. Nothing says the
  member must now tap Generate Program again, and the button is below the
  screen edge on a phone. I waited nine minutes on the page before checking:
  nothing had started.

  **Fixed and proven 2026-12-11.** PR #1089 merged and `generate-program-v3`
  deployed. A fresh first program then built end to end on the test account in
  169 seconds (plan at 80s, metcons 101s, week 1 written 159s, saved 169s) and
  the app opened the new program page. Still to do: generate month 2 again for
  the member whose job failed on 2026-12-10; a failed job is not retried.
- **P1-12 · Polish · Home still says to enter what is already entered.** With
  steps 1–3 complete and no program yet, the home card reads "Let's build it —
  Click below and tell us about your schedule, goals, and equipment — then hit
  Generate." Schedule, goals and equipment are done; only Generate is left.

## Pass 2 — Engine first run (2026-12-11)

### Engine setup

Clear and short: days per week, and the goal already filled in from the
profile with a line explaining that it is shared.

- **P2-01 · Confusing · Nothing says how Engine days relate to program days.**
  The profile asked for training days per week (4 entered). Engine asks again
  (3, 4 or 5) with no word on whether these are extra days or the same days.
- **P2-02 · Confusing · Granting Engine from the admin page leaves it locked.**
  Setup accepts the answers and "Start Day 1", then shows "Month 1 is locked.
  You have 0 months unlocked — the next month unlocks with your next monthly
  payment." The Engine needs two things: the `engine` entitlement and
  `engine_months_unlocked` of at least 1. A payment sets both. The admin
  "grant Engine" action adds only the entitlement; months are a separate admin
  control. Checked against live data 2026-12-11: 60 members hold Engine, 58
  have months unlocked, and the 2 at zero are both test accounts (one granted
  by SQL, one through the admin page). So no paying member is affected, but
  anyone comped from admin without the second step is locked out after setup,
  with a message about a payment that is not coming. Unblocked on the test
  account by setting the month count by hand.
- **P2-03 · To check, not verified · The admin "AI suite" grant uses feature
  names the app does not check.** It adds `ai_chat`, `program_gen`,
  `workout_review` and `workout_log`; the app checks `programming` for the
  program. If nothing maps one to the other, that button does not unlock
  programming.

### Time trial (Day 1) and training days

Works well. Choosing modality, then machine, then units is quick; the page says
"This time trial will set your first baseline for C2 Rowing Erg in Meters";
the baseline saved (2550 m in 10:00) and Day 2 opened with the equipment
remembered and the baseline shown as 255 m/min and 1:58/500m. Day 3 shows a
target for every round (2:04/500m, about 969 m). A heart rate of 400 is refused
with "Heart rate must be between 30 and 230."

- **P2-04 · Confusing · Leaving the timer loses it, with no warning.** Ten
  seconds into the 10-minute effort, a tap on Home in the tab bar leaves the
  page at once. Coming back shows the setup screen; the timer is gone. During
  an all-out effort a stray tap on the tab bar is easy.
- **P2-05 · Confusing · The output field accepts anything, including nothing.**
  "Save Baseline" is enabled with the field empty, and with 25 metres for a
  10-minute row. The code saves whatever number is there, or 0. I did not save
  a bad one. A baseline sets every later target, so a slip here (a missing or
  extra digit) silently skews the whole program. The heart-rate fields on the
  same form are checked; this one is not.
- **P2-06 · Polish · The example in the output field does not fit the unit.**
  It reads "e.g. 150" whatever the unit; for metres in 10 minutes that is far
  off.
- **P2-07 · Polish · Engine offers equipment the member said they don't have.**
  Ski and Treadmill are offered although both were unticked on the profile.
- **P2-08 · Polish · The finish screen says nothing about how it went.**
  After Day 2 it shows "960 metres, 03:00" and nothing against the baseline or
  the day's purpose. The review page is a blank coach chat.
- **P2-09 · Polish · "0% · 432 days" on the dashboard.** The headline progress
  figure counts against 432 days, which reads as a very long road on day one.
  Month 1 beneath it shows 8% after one session.
- **P2-10 · Polish · Leaderboard rows with tied ranks share a key.** The page
  logs "two children with the same key" for ranks 4, 7 and 10; rows can be
  duplicated or dropped when React hits this.

Two things for you to decide, not findings as such:

- The leaderboard shows members' full names by default, with "Appear as
  Anonymous in Settings" as the way out.
- The test account now appears on the live leaderboard (rank 29, 2 days). It
  can be set to Anonymous in Settings, or left.

Not yet tested in the Engine: a full timed session, interval scores, the
analytics sub-pages with more than two sessions, changing machine mid-program.

## Pass 3 — programming, first week (2026-12-11)

The program fits the profile: handstand work starts from wall walks and pike
push-ups, ring muscle-up transitions on day 4, back squat at 75% of the entered
max, and nothing uses the equipment that was unticked. The day page is clear:
warm-up, each block with its prescription, and Edit, Coach and Log on each.

### Finding today's workout

- **P3-01 · Confusing · Home does not show today's workout.** With a program in
  place, Home reads "Today's training — Pick up your program" with one button,
  "Open My Programs". Reaching Day 1 takes: Home → Open My Programs → My GAINS
  Program → (first time) the intro → Week 1 → Day 1. Nothing on Home, the
  Training tab or the program page marks which day is next.
- **P3-02 · Polish · "Got it — show me Week 1" does not show week 1.** The
  intro closes and all four weeks stay collapsed; the member taps Week 1
  themselves.

### Logging a day

Works well: Save is disabled until Rx or Modify is chosen, the notes offered
are specific to the movements in the block, a saved block collapses to
"Logged", and "Edit log" reopens it with the earlier entries.

- **P3-03 · Broken · A metcon score of `abc` is saved.** For an AMRAP asking
  "Result (rounds + reps)", typing `abc` and saving shows "Logged". The stored
  score is `abc`, next to the computed benchmarks (median 5+10, excellent
  5+11). No message. Anything that reads the score (percentiles, the coach, the
  week writer) gets text it cannot use.
- **P3-04 · Confusing · A logged block does not show what was logged.** The
  collapsed block says "Logged"; opened, it shows the prescription with ticks.
  The score, the RPE and the notes are only visible by tapping "Edit log".
  The benchmarks worked out for the metcon are not shown either.
- **P3-05 · Confusing · "Done" gives no feedback, and a part-logged day counts
  as nothing.** With two of four blocks logged, "Done" returns to the program
  page, which still reads "0 / 16 days" and "0/4 logged". Inside the week the
  day does say "2/4 blocks". Nothing on the day page says the day only counts
  when every block is logged, or which blocks are left. Skills and accessory
  blocks are easy to skip and would leave every day uncounted, which also
  holds back next week being written early.
- **P3-06 · Polish · RPE starts at 5.** The first tap on + moves RPE from "—"
  to 5, so reaching a typical 7 or 8 takes three or four taps.

With all four blocks logged, "Done" returns to the program page showing
"1 / 16 days", "1/4 logged" and "Done" on the day. "Modify" opens one field per
set, filled in with the prescribed reps. The calendar shows the day completed.

- **P3-07 · Polish · Finishing a day ends without a word.** After the last
  block and "Done" the member is back on the week list. No summary of the
  session, no word on the metcon against its benchmark, no pointer to tomorrow.
  Home still reads "Pick up your program" exactly as before.

## Pass 4 — the rest of programming and Engine (2026-12-11)

### Editing a block and the coach on a day (Week 1 Day 2)

"Today's training intent" loads and is specific to the member (goal, the day's
snatch weight, the left shoulder). The per-block **Coach** button on the metcon
gives a short game plan with an expected time. The block **Edit** button opens
an inline editor; changing the snatch from 125 to 115 lb saved and survived a
reload.

- **P4-01 · Polish · Training intent is one long paragraph.** Good content, but
  a single block of text on a phone. Short paragraphs or bullets would read
  better.
- **P4-02 · Confusing · A hand-edited weight keeps the old percentage.** After
  changing the snatch to 115 lb the line reads "6×2 · 115lbs (72%)". 72% was
  the percentage for 125 lb.
- **P4-03 · Confusing · The day coach says one thing and writes another.**
  Asked to swap burpees for something easier on the shoulder, the coach replied
  "Swapping burpees for box step-overs", then the workout became **Box Jump
  Over, 24-inch box**. The follow-up line did say "box jump overs".
- **P4-04 · Confusing · No receipt and no Undo for a change made on the day
  page.** The main Coach chat shows what was changed with an Undo. The day
  page's coach shows only text; the workout above changes silently (the member
  is scrolled down at the chat and does not see it) and there is no way back.
- **P4-05 · Confusing · The coach forgot its own change one message later.**
  Asked again to make the swap, it answered that the metcon "is already written
  with box jump overs … the program writer already accounted for your shoulder
  note". It had made that change itself a minute earlier.

### Week 2 being written

Logging one block on each of Days 2, 3 and 4 was enough for the week to count
as trained. Week 2 was written at the next hourly run (about 25 minutes later,
job complete, no errors). It shows on the program page with four full days, and
the "next week" line moved on to week 2 / Dec 25.

- **P4-06 · Polish · Nothing tells the member the new week arrived.** Home is
  unchanged and there is no "new" marker on Week 2.
- **P4-07 · Polish · The banner still says "Week 1 is written"** after week 2
  exists.
- **P4-08 · To decide · One logged block per day counts as "every day
  logged".** Week 2 was written from a week in which three days had a single
  skills block logged. That is the rule as written; noting it in case it is
  looser than intended.

### Workout review (Analyze Workout)

- **P4-09 · Broken · The analysis describes a different workout.** Pasted "4
  RFT: 20 wall balls, 10 toes to bar, 5 power cleans 135 lb". The result came
  back in 2 seconds and described a session with "a heavy clean and jerk
  strength block and ring muscle-up skill work" — that is Week 1 Day 4 of the
  member's program, not what was pasted — with the pasted triplet worked in as
  its metcon.
- **P4-10 · Polish · The page has no title or explanation.** The header says
  "Coach", the Training tab is lit, and the page is a bare text box.

### Engine — timer, finish, tools (Day 3)

Warm-up and "Pace this" both give good, specific answers. The timer runs with a
3-2-1 start; interval scores work (filling every round totals it; a partly
filled set leaves the total alone). Saved Day 3: 3785 m, HR 162/176, RPE 8.

- **P4-11 · Confusing · "Skip to End" has no confirmation and credits the full
  session.** One tap, right beside Pause, 4 seconds into a 32-minute session,
  goes straight to the results form showing "Work time: 16:00".
- **P4-12 · Polish · The Engine coach view has no way back.** Warm-up and
  "Pace this" open a full-screen chat with no Back button; the only way out is
  the bottom bar, which loses the workout screen.
- **P4-13 · Polish · Coach and page disagree on the time-trial pace.** The page
  says 1:58/500m; the coach says "you went 2:00 avg on the TT".
- The finish screen again says nothing against the target (3785 m against a
  goal of about 3876 m) — same as P2-08. It did show "Max Aerobic Power PR".

### Engine — analytics

All eight pages load with no sideways scrolling. Time Trials, Personal Records,
Targets vs Actual (target 242.3, actual 236.6) and My History show correct
numbers.

- **P4-14 · Confusing · Most analytics pages look empty until the machine is
  tapped.** Seven of eight pages open with only "Select Modality · C2 Row Erg".
  With one machine used, it could be selected already.
- **P4-15 · Confusing · HR Analytics says "No heart rate data"** although two
  sessions have heart rate. The numbers appear only after tapping a metric.
- **P4-16 · Polish · Counts disagree.** The analytics home says "2 workouts,
  1 time trial"; Overview says "3 sessions" and then lists 2 by equipment and 2
  by day type.
- **P4-17 · To check · Work:Rest shows "3:2" for a 4 min on / 4 min off
  session.** Day 3 is 1:1 on the workout screen.
- **P4-18 · Polish · HR "Sessions" metric shows "1.00".** A count shown with
  decimals.

### Engine — changing machine

Works well. Choosing the C2 Bike on Day 4 says there is no baseline for it,
offers "Do the time trial on this machine (Day 1)" and notes that today's
session stays next up. The workout can still be opened without targets.

### Admin "AI suite" grant (code read, not run)

- **P2-03 confirmed in code.** The admin "AI suite" grant adds `ai_chat`,
  `program_gen`, `workout_review` and `workout_log`. Nothing in the app checks
  the last three; programming is gated on `programming`. So that grant unlocks
  the coach chat only.

Not tested: checkout and payment, the monthly rollover to month 2, the "Tell
your coach" note box under a week, Engine months beyond the first.

## Status and follow-ups (2026-12-11, later)

### Fixed and merged

- **P1-10** generator failure — #1089.
- **P1-04, P3-03, P2-05** bad input accepted or lost — #1090. Profile times,
  metcon results and the Engine output are now checked on the screen.

### Corrections to findings above

- **P4-04 is not "no receipt and no Undo".** The receipt with Undo is built,
  but the member never sees it: when the coach changes the day, the page
  reloads its blocks behind the loading state, the chat is thrown away and
  rebuilt from saved history, and the receipt and the reply still arriving are
  lost. Fix proposed: refresh the blocks in place (`src/pages/DayPage.tsx`).
- **P4-05 (the coach forgot its own change) is closed without a code change.**
  #1087 already gives the coach a list of its saved changes. Production `chat`
  was running code from before that merge. After `chat`, `apply-block-edit` and
  `workout-review` were deployed, the coach listed both changes correctly.
- **P4-09 cause found.** For a pasted workout only the "training intent" call
  runs. Its prompt says every block (strength, skills, metcon) must be
  addressed, and the member's record with their program is sent alongside, so
  the missing blocks are filled in from the program. The block-by-block
  coaching never runs for pasted text. The route from a program day works.

### Added to the list

- **L-01 · Process · Merged server code can sit undeployed with nothing
  saying so.** #1087 was merged about 20 hours before its `chat` change was
  live, and the dashboard's "last deployed" time gave no clue. Wanted: a check
  that compares what is merged with what is deployed for each function, and
  says which functions are behind.
- **L-02 · Polish · The coach acted on a question.** Asked "what changes have
  you made?", it answered correctly, then added "Good news — the change is
  already in place", as if it had tried the swap again. Nothing was altered.
  The two parts ran together with no space ("…24-inch box.Good news").
- **L-03 · Data · A bad Engine session is on the test account.** A 25-meter
  entry for Day 4 was saved while testing the first version of the output
  check. The app has no way to delete a session; it shows in that account's
  history and on the leaderboard.

### Fixed and merged since

- **P4-04, P4-11** — #1091. The day page keeps the coach's receipt and Undo;
  Skip to End asks first.
- **P3-01, P3-02, P1-11** — #1092. Home opens the next workout in one tap; the
  program page opens the week you are in and marks the next day; "No — I'm
  ready" starts the build. The next day is the first written day with no
  training logged (founder's rule).
- **P2-04** — #1094. The tab bar is hidden while the Engine timer counts down
  or runs, and the timer is kept on the device: opening the day again picks it
  up on the real clock (paused stays paused). One timer at a time; a leftover
  is dropped 30 minutes after the planned finish or after a pause. Not
  covered: the results form is still lost if the member leaves it unsaved.
- **P3-04** — #1095. A logged block's collapsed row says what was done
  ("5×5 at 235 lbs · RPE 5", "5+12 · Rx"); opened, it shows "What you logged"
  with sets, score, notes and a metcon's benchmarks. Identical sets are
  written once; distances carry their saved unit. Day page only: the program
  page's week view has no logging, so nothing changed there.
- **Thin profiles at the evaluation** — #1096. The first press on Run
  Evaluation counts the blank lifts and conditioning times and offers to add
  them ("Add them first" / "No — run it"). The dialog at Save My Numbers is
  gone. Not seen in a browser: the test account has used its evaluation.
  Founder's ruling: program generation with no numbers is not a case to
  guard; nobody pays for it without entering them.
- **Finish summaries (P3-05, part)** — #1097. A program day shows a "Day
  complete" card with a line per block and "Next up", or "X of Y blocks
  logged. Still to log: …" when part done. The Engine finish screen states
  the result against its target and names the next day. RPE starts at 7 on
  first tap; a hand-edited weight clears the stale percentage. Seen in a
  browser: the day card only. "Next up" skips part-logged days because one
  logged block still counts a day as trained (P4-08, open decision).
- **Small batch (P1-02, P1-09, P2-09 and others)** — #1098. Saving a profile
  step with a required field blank now says what to add; a complete Step 1
  closes and opens Step 2; time fields open the number pad. The Engine
  dashboard's "Overall Progress" bar ("0% · 432 days") is removed. The
  leaderboard's duplicate-key error is fixed. The coach view has a visible
  "Back to Day N" on a phone. Seen in a browser: dashboard, leaderboard,
  coach view; profile notes by test only.
- **Out-of-date evaluation requirement** — #1099. The refusal message and one
  line of the evaluation instructions no longer say a 2k row and a run are
  required. Needs `profile-analysis`, `profile-analysis-v2` and
  `metcon-dry-run` deployed.
- **P2-07 closed by ruling:** Engine offering machines the member didn't tick
  is acceptable; members ignore them.
- **Profile and evaluation polish (P1-01, P1-05, P1-07, P1-12)** — #1100,
  front end only. The install card is the last card on Home and appears
  nowhere else. A field under the floating pill scrolls clear when tapped.
  Home and Programs say "ready to generate" once Step 3 is complete, and
  count only finished evaluations. Opening the profile while an evaluation
  started in the last 10 minutes is still running shows "Running your
  evaluation…" again. Seen in a browser: the install card and the pill.
  Not seen: the evaluation pick-up, the Home and Programs wording, the
  Android install card, the pill with the keyboard up. Left over: an
  evaluation that dies on the server without being marked failed still shows
  "Used" after 10 minutes.
- **The coach is a go-between (P4-03)** — #1101, instruction wording only.
  The coach settles which days and for how long, passes the member's request
  in their own words, and says nothing about the change until the writer has
  reported back. The writer decides what goes in. The on-file injury or
  equipment note is said once, after the change. Live check on the test
  account after `chat` was deployed: a single-day swap showed the receipt
  with Undo first and the coach's sentence second; a rest-of-week request
  showed nothing from the coach until the change was saved.
- **One writer call per week** — #1102. The named days of a week go to the
  change writer together, as the week writer writes a week in one call; a
  change reaching into more than one week is one call per week. Reply limit
  32,000 tokens, 300 seconds per call, a cut-off reply saves nothing, and a
  malformed block sends the week back once while time is left. Live check
  after `chat` and `metcon-dry-run` were deployed: a single-day change took
  17 s; a rest-of-week change (7 blocks over 3 days) took 55 s in one call,
  with the same replacement used for the same movement on different days.
  Not tested: a change that rewrites most of a five-day week, and a change
  across more than one week.

### Closed without a fix

- **P1-08 was a wrong finding.** A free member's evaluation already ends
  with "Turn This Evaluation Into Your Program". The test account did not
  show it because it already had Programming.
- **P4-06** — mostly answered by #1092 (Home shows "Next up"). No email or
  push when a week is written; closed unless a notification is wanted.
- **P4-10** — left alone.
- **L-02, the run-together text** — only happens when the coach uses a tool
  and nothing is saved. Left alone: a fix would be code around the AI's
  output.

- **P2-02 and P2-03 are not faults.** The admin grants (AI suite, Engine,
  Engine months) are old features that were switched off; no screen calls
  them. The leftover server code is removed in #1093.
- **P4-09 (workout analyzer on pasted text)** — left alone. The paste box is
  only reachable from old-format programs or by typing the address. Options
  later: remove the paste box, or retire the page.

### Founder's rulings (2026-12-12)

- **No code around AI behaviour.** When the AI behaves wrongly, fix its
  instructions. Nothing holds back, hides, rewrites or polices what it says.
- **The coach is a go-between.** The member talks to the coach; the coach
  passes the request to the writer; the writer makes the change; the coach
  reports it. The coach does not choose the replacement.
- **One writer, one set of rules.** A writer that changes a program follows
  the same rules as the writer that wrote it, and sees the plan. No rule is
  added for changes alone.
- **A change is one writer call per week.** The usual change is inside one
  week; more than one week is the exception.

### An outage that was not a fault in the app (2026-12-12)

The coach and the workout review both failed within a second ("Failed to
generate response", "Claude API call failed"). The AI provider's spend limit
had been reached. Buying credits did not clear it; resetting the limit did.

### Open: the change writer against the original writers

- **Agreed, to build: over-max weights.** A barbell weight above the
  member's max is lowered when a program is built (`clampLoadSanity`,
  max-attempt blocks skipped, member not told) but not when a block is
  changed. Run the same check on changes, so it is the same everywhere
  (founder, 2026-12-12).
- **Not yet looked at: samples and articles.** It rewrites metcons without
  the composer's sample workouts and articles. Needs a read of how the
  composer's library is loaded, for size and time.
- **Undecided: the coach's multi-day summary** comes back as a bulleted list
  although it is told "one or two plain sentences". For nine blocks the list
  reads better; allow it in the instruction, or leave it.

Done in #1104 (wording only; `chat`, `metcon-dry-run` and
`generate-program-v3` deployed): its instructions say the month's plan is in
the file it reads; its checklist has the week writer's lines on the plan,
the time allocation, what the member did and saved requests; its message
says "What the coach passed on". Founder: "every writer should see all of
the plan. All of the writers should be writing from the same information
framework." Live check: a single-day change took 19 s; a rest-of-week change
(nine blocks over three days) took 70 s. The plan was kept: clean days
stayed clean days on dumbbells, doubles and triples stayed as they were.

Watched, not faults (founder, 2026-12-12):

- On a "no barbell this week" request the writer added a dumbbell deadlift
  to a warm-up that held no barbell movement, to prepare for the changed
  lift. One case; sensible coaching.
- The line under a block collects earlier requests ("no squatting, jumping,
  pressing, overhead positions or barbell") after several stacked changes.
- The coach asking "just this week, or for good?" before a multi-day change
  is reasonable, even when the member has said how long.

### Open: programming

- **P4-01** — the training intent reads as one block of text. Left alone
  (founder, 2026-12-12).

Done in #1103 (front end only): the program page's starting-point note names
the weeks that are written (P4-07); the Programming sales page no longer
says "The coach proposes the revised block. You review it and tap Apply."
Still to do there: the screenshot beside it shows the old Apply and Keep
buttons and needs a new image.

### Open, small

- The program intro card still says "the coach proposes, you approve". The
  coach now makes the change and shows Undo. Suggested: "ask for changes — the
  coach makes them, and you can undo any of them."
- All Access members see only the Programming card on Home; no Engine
  shortcut.
- A member who logs one block and leaves sees Home point at the following
  day. The program page still shows the unfinished one as "1/4 blocks".

### Setting up a test or comp account by hand

There is no admin screen for this. In the SQL editor of project
`hsiqzmbfulmfxbvbsdwz` (check the project first: the other one has no
`user_entitlements` table), after creating the user under Authentication:

```sql
-- 1. Access. The app checks exactly these five names.
insert into public.user_entitlements (user_id, feature, source, source_kind)
select u.id, f, 'manual', 'admin'
from auth.users u,
     unnest(array['programming','engine','ai_chat','research_chat','nutrition']) f
where u.email = 'someone@example.com'
on conflict do nothing;

-- 2. Engine also needs a month unlocked, or every day reads
--    "Month 1 is locked". Run this after the member has opened the app once,
--    so their profile row exists; it changes nothing if it does not.
update public.athlete_profiles
set engine_months_unlocked = greatest(coalesce(engine_months_unlocked, 0), 1)
where user_id = (select id from auth.users where email = 'someone@example.com');
```

Paying members get both from the payment path. Names such as `program_gen`,
`workout_review` and `workout_log` are from an older design and unlock
nothing.

## Test setup notes (not app findings)

- The dev build must be opened at `http://localhost:5173`. The backend
  functions reject `http://127.0.0.1:5173` (not on the allowed origins list).
- The cloud environment must not attach the Supabase service role key to
  backend requests, or every function call is rejected and database calls run
  with admin rights. Use the `wodwisdom-user-testing` environment for this
  work.
