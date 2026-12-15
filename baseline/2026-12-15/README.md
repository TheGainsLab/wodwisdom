# Coach baseline, 15 December 2026

What the Coach was given, and what it said, before any of the one-source work
(stages 1 to 7) changes the app. Each later stage re-runs the same set and
compares.

Taken against the deployed app through the test rig (`metcon-dry-run`), which
saves nothing: no message stored, no question counted against a member.
Repository at `main` 77198d4 when taken. The deployed version was not checked
from here.

## What is here

- `members.json`: the 18 members, by short ID, with the Engine day and program
  day used for each.
- `captures/` (46): the exact text the Coach is given. No answer was produced.
  - `chat_numbers_*` (18), `chat_plan_*` (3), `chat_track_*` (1): Coach chat.
  - `engine_day_*` (11): the Engine day screen, each member on their next day.
  - `program_day_*` (6): the program day screen, first written day not logged.
  - `review_*` (7): the workout review's member text. No AI is called.
- `answers/` (16): real answers to fixed questions, one each. A spot check
  only: the Coach words an answer differently each time.
- `shared/`: the Coach's standing instructions and tool list, stored once per
  distinct version and referenced by name from each capture.
- `tools/`: the scripts as run. They expect the session's helper paths and
  need editing to run elsewhere.

## Removed before storing

- The member's name, CrossFit Games profile link and competitor number, which
  the Coach is sent inside the competition history block (11 captures). The
  text `[removed]` stands in their place.
- Full account IDs. Members appear by the first 8 characters only.

Checked after removal: no member email, no account ID, none of the 18
members' names. Not checked: names of other people a member may have typed
into a free-text note.

## Limits

- The library passages ("RELEVANT ARTICLES") are chosen by a small AI step and
  can differ between runs. Compare the member text, not that section.
- Engine day captures were sent without the target pace the member's browser
  normally works out and sends, because the rig cannot run the browser. Each
  says "No computed target pace is available for this exchange". A real
  member's Engine day chat carries the browser's figure today.
- Prompt and answer for the same question were taken minutes apart, not in
  one call.
- Model reported by every chat capture: claude-sonnet-4-6.
