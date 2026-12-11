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

- **P1-04 · Broken · A mistyped time is silently thrown away.** Entered `710`
  for the 1 Mile Run (meaning 7:10). Tapping "Section complete" showed
  "Saved ✓" with `710` still in the field. Nothing was stored for the mile, and
  after reload the field is empty. No message at any point. The member believes
  the number is in their profile and it is not, so the evaluation and program
  are built without it.
- **P1-05 · Confusing · The help text names a button that isn't there.** Under
  the save button: *Not finished? "Save work in progress" keeps what you've
  entered so you can come back.* There is only one button, "Section complete —
  save my numbers". A member who wants to stop halfway has no way to do what the
  text describes.
- **P1-06 · Polish · Time fields open the letter keyboard.** The MM:SS fields
  are plain text inputs with no numeric hint, so a phone shows the full
  alphabet keyboard for entering `7:10`.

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

## Test setup notes (not app findings)

- The dev build must be opened at `http://localhost:5173`. The backend
  functions reject `http://127.0.0.1:5173` (not on the allowed origins list).
- The cloud environment must not attach the Supabase service role key to
  backend requests, or every function call is rejected and database calls run
  with admin rights. Use the `wodwisdom-user-testing` environment for this
  work.
