# Re-run against the stage 1 preview, 15 December 2026

The Coach chat and program day part of the baseline, run again against
`chat-preview` after the owner deployed it from the stage 1 branch (c067fc0).
Same members, same questions, same program days. Taken through the test rig,
which saves nothing.

## What is here

- `captures/` (28): 22 Coach chat, 6 program day. No answer was produced.
- `answers/` (11): 8 Coach chat, 3 program day.
- `shared/`: standing instructions and tool list, stored once per distinct
  version and referenced by name from each capture.
- `tools/`: the scripts as run (`rerun.py`, the two comparisons, `store.py`).

Not re-run: Engine day and workout review. Stage 1 does not change them.

## Compared with the baseline captures

- 25 of 28 captures differ in the plan lines and nowhere else outside the
  library passages. Gone: "They already have AI Nutrition bundled" and "The
  user has everything — Engine, AI Programming, AI Nutrition, AI Coach".
  "This athlete has NO generated program" now reads "Where their record shows
  no generated program".
- 3 captures are identical: the two members with no plan (2e37970d twice,
  9a3eaf8a once).
- Library passages differ in 5 of the 6 program day captures. Why was not
  established.

## The answers

- All 11 end on a full stop or question mark, as did the 11 baseline answers.
  The rig does not report whether an answer hit its length limit, so the
  sentence-cut change was not exercised.
- No answer mentions nutrition, in either run.
- "How many questions left" is still answered three ways. Stage 2.

## Not covered

The page changes (stored day intent, gender tap, "Not scored" note) and
`compute-benchmarks` do not run through the preview.

## Removed before storing

As for the baseline: member name, CrossFit Games profile link and competitor
number (4 captures), and full account IDs. Checked after removal: no account
ID, no profile link, none of those names, no member email. Not checked: names
of other people a member may have typed into a free-text note.
