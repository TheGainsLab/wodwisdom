# Athlete analytics review

**Status:** group A (bugs) and the C-4 security check are done (2026-12-12). Everything else is waiting on the decisions in section 7.
**Scope:** athlete-facing analytics only (no admin pages, no nutrition). Engine and programming are treated as separate products because they are separate entitlements: some athletes have one, some have both.
**Method:** a read of the code, December 2026. No usage data was queried, so nothing here says how often a screen is actually used. Line numbers are as of the commit that adds this file.

How to use this doc: section 6 is the working list. Each item has an ID, a checkbox and a type:

- **Bug:** the screen shows something wrong. Fix it.
- **Decision:** two reasonable answers, and one is yours to pick. Some of these go against an earlier ruling recorded in the code.
- **Change:** an improvement we agree on before building.

Sections 1 to 5 are the evidence behind the list.

---

## 1. Where analytics live today

### 1.1 Surfaces

| Surface | Route | Product | Gate | How athletes get there |
|---|---|---|---|---|
| Engine Dashboard | `/engine` | Engine | Engine entitlement | Engine bottom tab |
| Engine Analytics (8 views) | `/engine/analytics` | Engine | Engine entitlement | "Engine Analytics" button on the dashboard; sidebar |
| Engine Leaderboard | `/engine/leaderboard` | Engine | Engine entitlement | **Button is admin-only** (`src/pages/EngineDashboardPage.tsx:494-495`); members can only type the URL |
| Engine training day: baseline tile, workout history, completion summary | `/engine/training/:n` | Engine | – | Start Day |
| Engine "Coach" | `/engine/training/:n/review` | Engine | **none in the page** | Day page buttons. A chat page plus the share card; no stats of its own |
| Calendar & Analytics | `/training-log` | Shared | Programming OR Engine | Training tab → card; sidebar; Engine dashboard "Training Log" button |
| Analytics tabs (Overview, Strength, Metcons, Skills, Accessory, Cardio) | `/training-log?view=analytics` | Programming | Programming entitlement | "Analytics" switch on the page above |
| Program progress | `/programs/:id` | Programming | Programming | Training tab → program |
| Day complete card | `/day/:id` | Programming | Programming | Program → day |
| Month in review (program and Engine) | `/review/:kind/:month` | Both | **none**; the edge function checks only that the athlete is signed in | Bottom of the Profile page only |
| AI evaluation history | `/profile` | Programming | – | Profile |
| Athlete Data (competition history) | `/athletedata` | Free | Open to all; `ATHLETEDATA_PUBLIC_TIER = true` (`src/lib/featureFlags.ts:31`) | Home tile, sidebar, Profile card |

Months in review are shown on the Profile page, not in either analytics area.

### 1.2 What each entitlement sees on Calendar & Analytics

This page is the shared entry point. `src/pages/TrainingLogPage.tsx` decides what to show at lines 509-516, 599-601 and 1717-1737.

| | Programming only | Engine only | Both |
|---|---|---|---|
| Page title | "Calendar & Analytics" | "Calendar" | "Calendar & Analytics" |
| Analytics tabs | yes | hidden; view forced to calendar | yes, but **no Engine data in them** |
| Engine sessions on the calendar | only leftover rows (fetched with no entitlement check, line 980) | yes | yes |
| "days completed" stat on the calendar | program + outside activities | Engine + outside activities | program + Engine + outside activities, under one label |
| Analytics "Total days trained" | program logs only | – | **program logs only**, on the same page as the calendar stat above |
| Footer link | "Back to Training Program" | **"Back to Training Program"** (to `/programs`, a product they don't have) | same |

The page has five names: "Calendar & Analytics", "Calendar", "Training Log", "your training log", and the route `/training-log`.

### 1.3 Engine-only athletes

They get the Engine Dashboard and Engine Analytics, plus a calendar without analytics. Their Engine month reviews are only on the Profile page. They have no route to the leaderboard.

---

## 2. Headline findings

1. **The same question gets different numbers on different screens.** "How many days have I trained?" has five definitions on the Engine side and about six on the programming side (sections 3.2 and 4.2). An athlete who compares two screens sees numbers that don't match, and nothing explains why.
2. **Some charts are wrong or mislabelled.** For example, Engine "Output Over Time" is sorted by size, not by date. "Best Pace by Day Type" charts the pace of the highest-output session. The heart-rate view opens empty. Programming tonnage is always shown in lb (section 3.3, section 4.3).
3. **Several views repeat each other.** Engine Analytics has eight views, and at least three of them draw the same one-bar-per-day-type chart. Programming Overview re-lists what the Strength, Skills, Accessory and Metcons tabs already show.
4. **Good screens are hard to reach.** The leaderboard is effectively hidden from members. Month in review sits at the bottom of the Profile page. Engine analytics views have no URLs, so a reload or the back gesture drops the athlete out.
5. **Engine has no trend chart.** Every Engine Analytics view uses horizontal bars. Nothing shows progress over time.
6. **Some work was built and never connected.** Three progress RPCs (`my_lift_progress`, `my_skill_volume`, `my_adherence`) and four progress-card components have no athlete-facing caller.

---

## 3. Engine findings

Files: `src/pages/EngineAnalyticsPage.tsx` (EA), `src/pages/EngineDashboardPage.tsx` (ED), `src/pages/EngineLeaderboardPage.tsx` (EL), `src/components/MonthReview.tsx` (MR), `supabase/functions/_shared/engine-analytics.ts` (ean), `supabase/functions/_shared/engine-review.ts` (erv), `src/pages/EngineTrainingDayPage.tsx` (TD).

### 3.1 Inventory

**Dashboard (`/engine`)**
- Tiles: "Current Day", "Completed" (no noun after the number).
- Goal row and coach notes.
- Start button, or a lock card when the next month isn't unlocked.
- Month grid: "{pct}% · week x of y", with a progress bar.
- Month view: day list with check, lock or play icons.

**Analytics menu**
- Tiles: "Workouts", "Time Trials", "Avg Perf".
- Eight cards, one per view.

**Analytics views**

| View | What it shows | Controls before a chart appears |
|---|---|---|
| Overview | Sessions, Avg Performance, Avg RPE; sessions by equipment; sessions by day type; energy-system paces and ratio; peak and average pace | Modality (for the paces) |
| My History | Output or pace per session for one machine and day type | Modality, then day type |
| Comparisons | Average output or pace per day type | Modality, then day types (multi-select) |
| Time Trials | Output per trial, plus the baseline card | Modality |
| Targets vs Actual | Target pace vs actual pace per session | Modality, then day type |
| Personal Records | "Best Pace by Day Type" | Modality |
| HR Analytics | Sessions, Avg HR, Avg Peak HR, Max Peak HR, Efficiency or Load per day type | Metric |
| Work:Rest | Average pace per work:rest ratio | Modality, then ratios |

**Leaderboard**
- Days Completed (last 30 days).
- Time Trials (pace, current baseline).
- Most Improved (% pace gain from first trial to best).

**Training day page**
- "{Machine} Baseline" tile.
- "Workout History": first 10 rows of an unlimited query.
- Completion summary with % of target and a PR badge.

**Engine month in review**
- Attendance with weekly dots.
- Machines used.
- Time trials.
- Sessions by type of day, with per-session detail.

### 3.2 Numbers that can disagree

| # | Concept | Definitions |
|---|---|---|
| E-D1 | Sessions / days | Dashboard "Completed" counts all sessions, including time trials, across all programs (ED:224; marked as a founder decision at ED:220-221). Menu "Workouts" counts non-time-trial sessions (EA:322). Overview "Sessions" counts all sessions including time trials (EA:361). Leaderboard counts distinct days in the last 30. Month review counts distinct positions in the current program since the last restart (erv:176). |
| E-D2 | Month completion | The dashboard treats any day behind the current-day pointer as done (ED:222-223). The review counts only logged days. A month can show 100% on the dashboard and "9 of 16" in its review, and the dashboard's own day list can show unticked days inside a "100% complete" month. |
| E-D3 | Time-trial count | The analytics tile counts `engine_time_trials` rows (EA:326). The review counts sessions with `day_type = 'time_trial'` (erv:201). |
| E-D4 | Personal record | Analytics "Best Pace by Day Type" takes the highest-**output** session and charts its pace, mixing units (ean:170-180). The PR badge on the completion screen and share card uses the highest pace, with units respected (`src/lib/engineService.ts:542-577`). The two can name different sessions. |
| E-D5 | Pace | My History and Records fall back to output ÷ work time when pace is missing. Comparisons, Work:Rest, Energy paces, Targets and the review use stored pace only. |
| E-D6 | Units | Only Energy System Paces sticks to one unit. History, Comparisons, Time Trials, Records, Work:Rest and HR Efficiency mix units and label the result with the first row's unit. |
| E-D7 | Performance colours | Analytics uses four bands (red below 85%). The completion screen uses three. The share card uses two accents. |
| E-D8 | Overview bars | The counts exclude time trials, but bar width divides by a total that includes them, so the bars never reach full width for anyone who has done a time trial (EA:393, 422). |

### 3.3 Broken or misleading

- **HR Analytics opens empty.** Switching views resets the metric to `'output'`, which isn't one of the heart-rate metrics (EA:233 vs EA:837-844), so the view shows "No heart rate data for this selection." until a metric is tapped.
- **"Output Over Time" / "Pace Over Time" in My History is sorted by value, not date** (EA:587-591). Date labels have no year.
- **The baseline card says "in 10 min" for every trial**, whatever its length (EA:717).
- **No unit on Targets vs Actual numbers.** Efficiency and Load have no unit and no explanation. Avg RPE shows no scale.
- **Missing empty states.** Comparisons renders nothing when there's no data. Targets, Records and Comparisons show an empty "Select Modality" card when the athlete has no sessions. Work:Rest can come up blank after a ratio is selected.
- **Leaderboard viewer row.** When the viewer is outside the top 10, their row sits directly under rank 10 with no divider, although the code comment says there should be one (EL:91).
- **Load errors are swallowed.** A dashboard load failure reads as "Day 1, 0 completed" (ED:124-126). A leaderboard error reads as "not enough athletes".

### 3.4 Redundant

- The menu tiles repeat Overview's tiles, one renamed ("Avg Perf" / "Avg Performance") and one redefined ("Workouts" / "Sessions").
- Personal Records, Comparisons and the HR "Sessions" metric all draw one bar per day type for one machine, with different maths behind each.
- Targets vs Actual repeats "% of target" from the completion screen, the review and the share card, but drops the percentage.
- Sessions by machine and by day type appear in Overview and again in the month review.
- The current time-trial baseline appears in three places: the Time Trials card, the day page tile and your row on the leaderboard.

### 3.5 Navigation

- **Leaderboard:** the button is admin-only, left over from Tier-1 testing (ED:494). There's no sidebar link.
- **Analytics views:** each is local React state with no URL, so there are no deep links, a reload returns to the menu, and the back gesture leaves Analytics. Most charts are about four taps from the menu.
- **Engine month review:** no link from any Engine page. On phones the review page's only back control is hidden.
- **`/engine/taxonomy`:** no link anywhere.
- **Coach page:** no entitlement check, so a lapsed Engine member keeps it. Month reviews are likewise open to anyone signed in. The month review is arguably fine to keep after a lapse; the Coach page needs a decision.

### 3.6 Naming

| Concept | Names used |
|---|---|
| Machine | Equipment, Modality, Machines |
| Unit of training | Workouts, Sessions, Completed, days, Days Completed, days trained |
| Effort | RPE, Effort |
| Performance | Avg Perf, Avg Performance, % of target, Targets vs Actual |
| Day type | Day Type, type of day; lower-case badges in one place, Title Case elsewhere |

### 3.7 Data loading

- `loadCompletedSessions` selects every column with no limit. The dashboard calls it twice, the second time only to count rows (ED:114-118). Analytics calls it once.
- Time-trial queries have no limit.
- The month-review edge function pulls every session twice per review.

---

## 4. Programming findings

Files: `src/pages/TrainingLogPage.tsx` (TLP), `src/components/MetconsTab.tsx` (MT), `src/components/MetconHeatmap.tsx` (MH), `src/components/PerformanceGrid.tsx` (PG), `src/pages/ProgramDetailPage.tsx` (PDP), `src/components/MonthReview.tsx` (MR), `supabase/functions/_shared/program-review.ts` (PR.ts).

### 4.1 Inventory

**Calendar**
- Month grid: completed, in progress, scheduled.
- "days completed" and "days scheduled" for the month.
- Day sheet listing program blocks, Engine session cards and outside activities, with editing.

**Analytics tabs**

| Tab | What it shows |
|---|---|
| Overview | Total days trained (lifetime) and last 30 days; program progress for the latest 3 programs; last-7-days summary with a top set; recent workouts list (10 at a time, expandable, metcon entries editable) |
| Strength | Shared 30/90/180/All window; tonnage and top set per lift group; per-lift cards with an unlabeled e1RM sparkline, "% of 1RM", "Top set per session" and "Estimated 1RM per session" charts, and a session ledger |
| Metcons | Performance Grid (percentile by time domain × barbell); Skill cost; Power (average W/kg, power vs duration chart, power by time domain); Heatmap of movement × time domain with drill-down; searchable History |
| Skills | Rep volume and hold time per skill family; family cards with sparkline, self-rating, per-session chart and ledger |
| Accessory | Per-movement cards with sparkline and ledger; sort controls; no summary chart |
| Cardio | Per-machine best watts and the latest 8 sessions; shown only when cardio blocks exist. **No Engine data** |

**Elsewhere**
- Program page: "Progress x / N days" and per-day "{saved}/{total} blocks".
- Day page: "Day complete" card with each block's result and percentile, "{n} of {total} blocks logged", and Next up.
- Home: Next up only. No stats, and no tile for Calendar & Analytics.
- Profile: editable 1RMs, skills and benchmarks; AI evaluation history; the **Month in review list**.
- Program month in review: attendance, strength with % of max, accessory, skills, metcons (no percentile or power), and outside activities.
- Athlete Data (competition): Summary (Performance Grid, Skill cost, best results), Power, All Movements, Signature profile.

### 4.2 Numbers that can disagree

| # | Concept | Definitions |
|---|---|---|
| P-D1 | Days trained | Calendar "days completed" includes Engine and outside activities (`src/components/WorkoutCalendar.tsx:66-72`). Overview "Total days trained" counts completed program logs only. "Last 7 days: N workouts" counts logs of any status, not days. "Days on this program" counts completed logs in that program. Program page "x / N days" puts outline days in the denominator. Month in review "x of N days trained" counts in-progress days that have logged work and leaves outlines out of the denominator. |
| P-D2 | Denominators | The code records a founder ruling of "positive counts only, no denominators" for Overview (TLP:622-624), yet the program page and the month review both show x-of-N. |
| P-D3 | Sets, reps, tonnage | On the Strength card header, sets, reps and tonnage ignore the `sets` field (TLP:1324-1329). The ledger inside the same card multiplies by it (TLP:2865-2867). Accessory and Skills multiply by it. Month in review multiplies and also drops skipped entries. |
| P-D4 | % of 1RM | The Strength card divides the window's best by the profile 1RM of the lift group, so the Clean & Jerk card pools cleans, power cleans and jerks against the C&J 1RM. Month in review uses the specific lift. Estimated 1RM is a third number on the same card. |
| P-D5 | PR badge | A running maximum inside the selected window, so changing 30/90/180/All changes which rows say "PR". Strength badges the first weighted entry; Accessory requires beating an earlier one. |
| P-D6 | Metcon percentile | Performance Grid averages per block over the last 200 logs. The Heatmap averages per entry row over the athlete's whole history. The two can disagree on the same time domain. |
| P-D7 | Metcon W/kg | Overview and Cardio show the stored value. The Metcons tab recalculates from the current profile bodyweight. The same workout can show two W/kg figures. |
| P-D8 | "All" | On Strength, Skills and Accessory, "All" means the latest 200 logs but is labelled all time. Overview totals and the Heatmap really are lifetime. |

### 4.3 Broken or misleading

- **Tonnage is always shown in lb**, even for kg athletes (TLP:2642).
- **Wrong ordinals:** `{percentile}th %ile` produces "1th", "22th", "93th" (TLP:2051, 2424; MT:349). Other screens already use a correct helper.
- **Dates show a day early west of UTC** wherever `new Date('YYYY-MM-DD')` is used: the Cardio tab (TLP:3483) and the heatmap drill-down (MH:179). Window cutoffs compare UTC dates against local ones (TLP:1279 and similar).
- **Engine card on the calendar:** the performance ratio shows as a bare "NN%" with no label (TLP:1897).
- **Unexplained labels:** sparklines have no label or axis and show three different metrics depending on the tab. The "N ev" and "{n}x" suffixes aren't explained, and the Short/Medium/Long boundaries aren't stated anywhere.
- **Month review errors:** an unfinished month shows "We couldn't load this review. Please try again." instead of "no review yet", because the function returns 404 and the page treats that as an error.
- **Cardio "+N more"** is plain text with no way to expand it.
- **Overview with no logs:** shows two zero tiles and an empty "Recent workouts" heading when the athlete has a scheduled day or an Engine session.
- **Edits fail silently:** a failed edit or delete gives no feedback (TLP:699-701, 725-727).

### 4.4 Redundant

- **Overview "Recent workouts"** re-lists what the Strength, Skills, Accessory and Metcons tabs show, and metcon entries can only be edited there.
- **Metcon history is listed in six places:** recent workouts, Metcons History, heatmap drill-down, Skill-cost rows, the calendar day sheet and the month review.
- **Top set / best weight appears in six places**, under five names: Top Set, Best (90d), BEST:, Best set, PR.
- **Two percentile views:** the Performance Grid and the Heatmap answer nearly the same question ("where am I weak by time domain") with different maths.
- **The same three components appear in training (Metcons) and in competition (Athlete Data)** with different titles: the Performance Grid, Skill cost and the W/kg chart.

### 4.5 Navigation

- **Calendar & Analytics:** two taps from the Training tab. Analytics is the third tap, and each tab is a fourth. The selected tab isn't in the URL.
- **Bottom bar highlighting:** the Training tab lights up for `/athletedata`, which isn't reached from Training. No tab lights up for `/day`, `/profile` or `/review`.
- **Month in review:** reached by scrolling to the bottom of Profile and expanding a closed section. Its back button always goes to Profile, and the sidebar can't be opened from it. It covers only the current, non-archived program, so an archived program's months have no review.
- **Controls are inconsistent across tabs:** the window toggle is on Strength, Skills and Accessory only, and its setting is shared between them. Sort is on Accessory only. Search matches the group name, not the movement names inside it.

### 4.6 Dead code

- The `my_lift_progress`, `my_skill_volume` and `my_adherence` RPCs (`supabase/migrations/20260904030000_my_progress_rpcs.sql`) have no caller.
- `AdherenceRowCard`, `LiftProgressCard`, `SkillVolumeCard` and `AdherenceMetric` in `src/components/progress/ProgressCards.tsx` are unused. The admin page keeps its own copies. The header comment describes a "My Progress page" that doesn't exist.
- The "No Cardio Data" empty state can never render.
- Fields that are fetched or returned but never shown: `performance_tier`, `median_benchmark`, `excellent_benchmark`; the month-review list's `trained` and `completed` counts; the leaderboard's `total_output`.
- Stale comments still describe Athlete Data as admin-only.

### 4.7 Data loading

- `training_schedule` is loaded with no limit and no date bound (TLP:736-746).
- Blocks and entries for 200 logs are loaded with no limit. If the database's default row cap applies, data would be truncated silently; this was not checked.
- The Metcons History list has no pagination.
- `get_metcon_frequency` and `get_metcon_drilldown` take the user id from the client instead of `auth.uid()`. Row-level security keeps this safe (see item C-4).

---

## 5. Where Engine and programming meet

They are separate products, but these points overlap. They matter most for athletes with both entitlements.

| # | Overlap | Effect |
|---|---|---|
| X-1 | Calendar "days completed" mixes program, Engine and outside activities. Analytics "Total days trained" on the same page counts program logs only. | Two different numbers on one page |
| X-2 | Engine sessions show on the calendar with a stats card (ratio %, output, pace, HR, editable RPE), and Engine Analytics shows them again with different definitions | Same session, two styles |
| X-3 | Engine sessions and time trials are loaded on the calendar with no entitlement check | A lapsed Engine athlete still sees them. Probably harmless, but it is a decision |
| X-4 | Month in review for both products lives on the Profile page, not in either analytics area | Neither product's athletes find it naturally |
| X-5 | Cardio tab (programmed cardio) and Engine (machine conditioning) both show machine power and pace with no cross-reference | An athlete with both may expect their rowing in both places |
| X-6 | Engine "Day N" uses three different numbering bases on the calendar: sequence position, program day number and catalog day number (TLP:1861, 1895, 2213) | The same day can show different numbers |
| X-7 | RPE is editable on the calendar's Engine card but nowhere in Engine Analytics; it is called "RPE" in one place and "Effort" in the review | Inconsistent |

---

## 6. Recommendations

Ranked within each group: athlete-visible correctness first, then consistency, navigation, trimming and cleanup.

### A. Fix wrong numbers and broken screens (Bugs; small, safe)

- [x] **A-1** Engine HR Analytics: default to a heart-rate metric (e.g. Avg HR) so the view doesn't open empty. EA:233. *Done: opens on Avg HR.*
- [x] **A-2** Engine My History: sort by date and add the year to the labels, or rename the chart. EA:587-591, 79-82. *Done: newest first, year on labels, local dates. The line chart is still D-2.*
- [x] **A-3** Engine Personal Records: pick the best pace per day type, respect units and show the date. Use the same rule as the PR badge. ean:170-180. *Done: best pace per day type in the machine's main unit (the badge rule), with dates. Test updated.*
- [x] **A-4** Engine baseline card: replace the hard-coded "in 10 min" with the trial's actual duration. EA:717. *No change needed: all 36 Engine time trials in the catalog are 10 minutes (`engine_catalog_full.csv`), so the text is correct.*
- [x] **A-5** Engine Overview bars: use the same total for the bar width as for the counts. EA:393, 422. *Done.*
- [x] **A-6** Programming tonnage: show it in the athlete's own unit. TLP:2642. *Done: converts to the profile unit.*
- [x] **A-7** Percentile ordinals: use the existing helper (`dayProgress.ts`) everywhere. TLP:2051, 2424; MT:349. *Done: shared `src/lib/ordinal.ts` with a test. The four older private copies are left for E-3.*
- [x] **A-8** Date parsing: use the existing local-date helper on the Cardio tab and the heatmap drill-down; use local dates for window cutoffs. TLP:3483, 1279 and similar; MH:179. *Done: cutoffs use `localDateString`; Cardio and drill-down dates read as local.*
- [x] **A-9** Month review: when the month has no review yet, say so instead of showing a load error. `month-in-review/index.ts:49`, `MonthReviewPage.tsx:36`. *Done in the client (a 404 means no review); no function deploy needed.*
- [x] **A-10** Strength card: count sets and tonnage the same way as its own ledger (multiply by `sets`). TLP:1324-1329. *Done. The loggers save one row per set, so current numbers don't change.*
- [x] **A-11** Units on charts: show units on Targets vs Actual; explain Efficiency and Load or drop them; stop labelling mixed-unit charts with the first row's unit (filter to one unit, like Energy System Paces does). *Done: one unit per chart (machine's main unit), pace unit and % of target on Targets, explanations for Efficiency and Load. Tests added.*
- [x] **A-12** Error handling: show an error message instead of zeros on the dashboard, leaderboard and edit/delete failures. *Done: dashboard message with Try again, leaderboard error note, alerts for failed edits and deletes.*

### B. One definition per concept (Decisions first, then Changes)

- [x] **B-1 Decision: what is a "day trained"?** Pick one rule per product, write it down and use it on every screen.
  - Suggested for programming: a date with at least one logged set or metcon result, whether the log is completed or still in progress. This matches Month in review.
  - Suggested for Engine: a distinct program day with a completed session; time trials counted separately.
  - Affects E-D1, E-D2, P-D1 and X-1.
  - **Decided (Matt, 2026-12-12; refined the same day):** analytics shows the days on which training occurred. Finishing a workout is not the test.
    - **Analytics:** a day trained is a date with logged work inside the app, programming or Engine. Program work uses the day-trained rule: a logged set or a metcon result, whether the log is finished or in progress. Engine counts completed sessions, time trials included. Outside activities never count.
    - **Calendar:** a plain record of what was done. Program work, Engine sessions and outside activities all mark the date. No "days completed" count.
  - **Done (2026-12-12):**
    - Calendar: every date with training gets the filled cell with a check mark. The in-progress state and the "days completed" stat are gone; "days scheduled" stays.
    - Analytics Overview: "Total days trained", "Last 30 days" and "Days on this program" follow the rule. This needs migration `20261212100000_my_training_counts_trained_days.sql`, which is **not yet deployed**; until it is, the Overview counts are unchanged.
    - The pure rule now lives in `supabase/functions/_shared/day-trained-rule.ts`, shared by the server and the app.
  - **Also decided (Matt, 2026-12-12):** the Overview totals count programming and Engine days together. From the top-level count, athletes should be able to get more detail for either product.
  - **Also done (2026-12-12):**
    - Program page: counts days trained by the rule (logged work, finished or not), shown as "Days trained {n}" with no total (B-4). The per-day Done badges are unchanged.
    - Engine dashboard: the "Completed" tile is now "Days trained": every completed Engine session, any program, time trials included.
  - **Also decided (Matt, 2026-12-12):** each Engine program day is a training day. Two Engine sessions done on one date are two days trained, like doing day 1 and day 2 back to back.
  - **Also done (2026-12-12):**
    - Engine dashboard "Days trained" counts every completed session, not distinct dates. Month in review already counted program days this way and is unchanged.
    - Overview totals (in the same undeployed migration) = programming days + Engine days. Programming days are distinct dates with program work or a finished prose log. Engine days are completed sessions. The two are added, not merged, so a date with a program workout and an Engine session counts as two days trained. "Days on this program" counts programming only.
    - The shared rule file and the calendar have no Engine counting, so they are unchanged. The calendar still marks a date once.
  - **Also decided (Matt, 2026-12-12):** programming counts each program day too, matching Engine. Two program days logged on one date are two days trained (rare on the programming side).
  - **Also done (2026-12-12):**
    - Overview (same undeployed migration): programming days are now program days with logged work, not dates. A program day counts once however many logs or dates it took: one day done over two dates is one day trained. A log with no program day (for example a v1 prose log) counts on its own. For "Last 30 days" a program day's date is its latest worked block. "Days on this program" counts that program's days.
    - Program page "Days trained" and the program month review already counted program days, so they are unchanged.
    - The calendar still marks a date once. "Last 7 days: N workouts" counts logs, a different measure, and is unchanged.
  - **Not yet on the rule:**
    - The leaderboard's "Days Completed" counts distinct program days in the last 30 days, not dates. Changing it needs a migration; the leaderboard stays admin-only (C-1), so this is low priority.
    - Engine Analytics "Workouts" and "Sessions" count sessions, not days, so they are a different measure. Keep them, but name them consistently (B-5).
    - A drill-down from the Overview totals into each product's detail has not been built.
  - **Click-through (2026-12-13), local dev build with fixture data, no live database:** see section 9.
- [x] **B-2 Decision: calendar "days completed" for athletes with both products.** *Resolved by B-1 (2026-12-12): the stat is removed. The calendar marks every trained date instead.* ~~Options: (a) keep the combined count but label it "days trained (all)"; (b) show a split by product; (c) count programming only on this page.~~
- [x] **B-3 Decision: Engine month progress.** Should days behind the pointer count as done (dashboard) or only logged days (review)? Whichever you pick, both screens should agree.
  - **Decided (Matt, 2026-12-12):** Engine counts only what you logged.
  - **Done:** the dashboard's month cards and month header count a day as done only when a session was logged at it, the month review's own test. Cards, header, day ticks and review now agree. A month the athlete has moved past without finishing shows "{pct}% logged". "Week x of y" on the current month comes from the athlete's position. The "Carried over from your previous schedule" label is removed.
- [x] **B-4 Decision: denominators.** Your earlier ruling was "positive counts only" on Overview. The program page and month review break it. Keep the ruling and remove the x-of-N, or allow x-of-N on those two screens and record that as a ruling.
  - **Decided (Matt, 2026-12-12):** the program page shows just the number of days trained, not "of N".
  - **Done:** "Progress x / N days" and its bar are now "Days trained {n}".
  - **Also decided and done (Matt, 2026-12-12):** Month in review drops the "of N" as well. Attendance shows the count alone, and each week shows its count. The day dots stay. This applies to both the program and the Engine reviews.
- [ ] **B-5 Change: one vocabulary.** Suggested: **Machine**, **Session**, **Day type**, **RPE**, **Percentile** (written "62nd percentile"), **1RM**, **Best**. Apply it across both products.
  - **Decided (Matt, 2026-12-14):**
    - **Modality** for the rower, bike, ski erg, run and so on ("some people run"). Replaces Equipment and Machines.
    - **Session** for one Engine workout (replaces Workouts).
    - **Days trained** for days counted (the leaderboard's "Days Completed").
    - **RPE** for how hard it felt (replaces Effort in Month in review).
    - **% of target** for performance (replaces Avg Perf and Avg Performance).
    - **Day type**, written the same way everywhere (replaces "type of day").
    - **62nd percentile** for ranking (replaces "%ile").
  - **To do:** apply on every athlete screen.
- [ ] **B-6 Change: one performance-colour scale** used by Engine Analytics, the completion screen and the share card.
  - **Checked (2026-12-14):** the bands already agree except below 85%: Engine Analytics shows red (`EngineAnalyticsPage.tsx:89-92`), the completion screen yellow (`EngineTrainingDayPage.tsx:2445`). The share card labels only "% above target" (105%+) and "Held target" (95–105%), and nothing below.
  - **Decided (Matt, 2026-12-14):** drop red. 105%+ green, 95–105% normal, below 95% yellow, everywhere. The share card stays as it is.
  - **To do:** remove the red band in Engine Analytics.
- [ ] **B-7 Change: one W/kg.** Always use the personalised figure, falling back to the stored one when there's no bodyweight. Apply it in Overview, Cardio and Metcons.
  - **Decided (Matt, 2026-12-14):** yes. Overview (Recent workouts) and Cardio recalculate W/kg from the athlete's profile bodyweight, as the Metcons tab does; the stored figure (84 kg men / 64 kg women basis) only when no bodyweight is on file. Old workouts use today's bodyweight, as Metcons already does.
  - **To do:** apply in Overview and Cardio, sharing the Metcons tab's calculation.
- [ ] **B-8 Change: honest windows.** Either make "All" really mean all time, or label it "last 200 workouts". Say when Program progress shows only the latest 3 programs.
  - **Decided (Matt, 2026-12-14):**
    - "All" on Strength, Skills and Accessory loads every workout, not the latest 200.
    - Program progress: leave as is. A card is a whole program (its months inside it), so the 3-program limit matters only to an athlete who started more than 3 programs.
  - **To do:** with B-9.
- [ ] **B-9 Bug: history cut off at 1,000 rows.** Found 2026-12-14. The database returns at most 1,000 rows per request (seen in production 2026-11-16, `engine-continuum-backfill/index.ts:59-61`; `member-record.ts:162-165`). Reads that can pass it lose rows silently, in no set order.
  - **Decided (Matt, 2026-12-14):** load in batches on every athlete screen that reads history. Admin screens not for now.
  - Checked, by screen:
    - **Calendar & Analytics** (`TrainingLogPage.tsx`), at risk now:
      - the sets of the latest 200 workouts, one request (:1044), and their counts-toward labels (:1073). About two months of full logging passes 1,000, so the 30/90/180-day stats can already be missing sets;
      - the blocks of those workouts, one request (:1040): about 5 a workout, so near the cap;
      - archived programs' days, `.limit(5000)` (:1001), which the cap holds to 1,000;
      - Engine sessions and time trials, `.limit(400)` each (:1008, :1030): complete up to 400.
    - **Program page** (`ProgramDetailPage.tsx`): logs and blocks are already read 100 logs at a time; safe. The program's own days (:630) are one request, safe below about 1,000 days.
    - **Home, Next up** (`nextProgramDay.ts:98`): a program's saved blocks in one request; a long program with many logged days can pass 1,000, so Next up could be wrong.
    - **Engine screens** (`engineService.ts:485, :524`): all completed sessions in one request, cut off after 1,000 (about 4 years of Engine). Rare.
    - **Member record** (the coach's view): already batched, no change.
  - **User experience:** batches run side by side, so the extra wait is small (a fraction of a second for a few thousand sets). Athletes under the cap see no difference.

### C. Navigation and access (Changes, some Decisions)

- [x] **C-1 Decision: open the Engine leaderboard to members.** The page and RPCs are already gated to Engine; only the button is admin-only (ED:494). If yes, add the button for everyone and a sidebar link.
  - **Decided (Matt, 2026-12-12):** keep it admin-only. No code change: the dashboard button stays admin-only.
  - **URL access (Matt, 2026-12-12):** the page and its RPCs check only the Engine entitlement, so a member could open `/engine/leaderboard` by typing the URL. Matt: keep admin-only by the button; no page or database check needed.
- [ ] **C-2 Change: give each Engine Analytics view a URL** (`/engine/analytics/history` and so on) so back, reload and deep links work.
- [ ] **C-3 Change: put Month in review inside each product.** Link Engine months from the Engine dashboard and program months from the Analytics Overview. Keep the Profile list if you like. Fix the review page's back and menu buttons on phones.
- [x] **C-4 Security check: `get_metcon_frequency` and `get_metcon_drilldown`.** Checked 2026-12-12 against the migrations: **no leak.** Both are plain `LANGUAGE sql` functions without `SECURITY DEFINER`, so they run with the caller's rights. `workout_logs`, `workout_log_blocks` and `workout_log_entries` all have row-level security with own-rows-only select policies (`supabase/migrations/20260229000000_workout_logs.sql:21-58`, `20260231000000_workout_log_blocks.sql:20-25`), and no later migration widens them. Passing another athlete's id returns nothing. `get_metcon_heatmap` follows the same pattern. Not verified against the live database.
  - [ ] **C-4a Decision (optional hardening):** drop the `p_user_id` argument and use `auth.uid()` inside the functions, so the safety doesn't rest on row-level security alone. Needs a migration, a deploy and a small change in `src/components/MetconHeatmap.tsx`.
- [x] **C-5 Decision: access after a lapse.** Should a lapsed Engine member keep the Coach chat page (no gate today), Engine month reviews and Engine sessions on the calendar? Suggested: keep history (reviews, calendar) and gate the Coach.
  - **Decided (Matt, 2026-12-14):** "users can keep access to what they did but can no longer use the coach or the programs. However they can see their numbers."
    - Keep: their history and numbers (analytics, month reviews, calendar sessions).
    - Lose: the Coach chat and the programs (starting or scheduling training).
    - The Coach chat is blocked only when the member has no active subscription at all; a member who lapses on Engine but keeps programming keeps the Coach (Matt, 2026-12-14).
  - **To do:** gate the Coach chat for members with no active subscription; check that month reviews and calendar sessions stay open. Engine Analytics look-back is already done (section 9).
- [ ] **C-6 Change: entitlement-aware page copy.** Engine-only athletes shouldn't see "Back to Training Program". Give the page one name everywhere (suggested: "Calendar & Analytics" for programming athletes, "Calendar" for Engine-only athletes) and rename the Engine dashboard's "Training Log" button to match.
- [ ] **C-7 Change: bottom bar highlighting.** Highlight Training for `/day` and `/review/program`, Engine for `/review/engine`, and nothing for `/athletedata`.
- [ ] **C-8 Change: keep the Analytics tab in the URL** (`?view=analytics&tab=strength`).
- [x] **C-9 Decision: `/engine/taxonomy`.** It has no links. Link to it or remove it.
  - **Decided (Matt, 2026-12-14):** not needed. **To do:** remove the page and its route.

### D. Trim and restructure (Decisions; bigger)

- [ ] **D-1 Engine Analytics from 8 views to about 5.** Proposed:
  - **Overview:** menu tiles folded in.
  - **Progress over time:** a real line chart of pace by date, per machine and day type. Replaces My History; Time Trials becomes a series on it.
  - **By day type:** merges Comparisons, Personal Records and the HR "Sessions" metric into one chart with a metric switch (avg pace, best pace, sessions, avg HR).
  - **Targets:** shown as a % of target over time.
  - **Heart rate**, if usage justifies keeping it.
  - **Work:Rest:** keep or fold in.
- [ ] **D-2 Engine: add a trend view.** None exists today. This is the most likely thing Engine athletes want to see and can't. Could be part of D-1.
- [ ] **D-3 Programming Overview:** keep the counts and Program progress. Replace "Recent workouts" with a short "this week" summary that links into the tabs, and move metcon entry editing to the Metcons tab or the calendar day sheet.
- [ ] **D-4 Metcons: one weakness view.** Keep the Performance Grid **or** the Heatmap as the main one and make the other its drill-down, so the two can't disagree.
- [ ] **D-5 Top set / PR:** one definition ("best ever" or "best in window", clearly labelled) used by Strength and Accessory.
- [ ] **D-6 Strength card:** label the sparkline (e1RM) and choose between showing the profile 1RM and the estimated 1RM, or explain both.
- [x] **D-7 Decision: Cardio vs Engine.** For athletes with both, should the Cardio tab mention or link to Engine data? Or keep the two strictly separate (suggested, per the entitlement split)?
  - **Decided (Matt, 2026-12-14):** keep them separate. No change.

### E. Cleanup (no visible change)

- [ ] **E-1** Delete or wire up the `my_*` RPCs and the unused progress cards. Decide whether a "My Progress" page is still wanted; if not, delete them.
- [ ] **E-2** Remove the dead Cardio empty state, the dead locked-month branch on the dashboard, and the unused fields from queries.
- [ ] **E-3** Fix stale comments (Athlete Data "admin-only"; contradictory time-trial tick notes). Fold the four private `ordinal` helpers into `src/lib/ordinal.ts`.
- [ ] **E-4** Query hygiene: select only the columns needed; stop the dashboard's second all-sessions query; bound `training_schedule`; paginate Metcons History; check the database's default row cap.
- [ ] **E-5** Engine "Day N": one numbering base on the calendar (X-6).

---

## 7. Open decisions (summary)

These shape the rest of the plan, so they come first:

1. **B-1** What a "day trained" is, per product.
2. **B-2** The calendar count for athletes with both products.
3. **B-3** Engine month progress rule.
4. **B-4** Denominators: keep the "positive counts only" ruling or not.
5. **C-1** Open the leaderboard to members.
6. **C-5** What lapsed members keep.
7. **D-1 / D-4** Appetite for trimming Engine views and merging the two metcon percentile views.
8. **D-7** Cardio vs Engine for athletes with both.

## 8. Not covered or still to verify

- **Usage data:** how often each view is opened. This would sharpen section D. The reporting tables in Supabase may already hold it.
- **Engine training day page** (`src/pages/EngineTrainingDayPage.tsx`, about 2,600 lines): only its stat areas were read.
- **Nutrition:** not included.
- **Database row cap:** the default max-rows setting was not checked.
- **Signature profile:** whether it reads program-log metcons was not checked.
- **Metcon RPCs (C-4):** checked against the migrations, not the live database.

## 9. Click-through, 2026-12-13

Run on the branch's local dev build in a headless browser, desktop and phone width. Every Supabase request was answered inside the browser from a fake athlete with both products. No request reached the live project. "Total days trained", "Last 30 days" and the per-program counts came from the undeployed `my_training_counts` migration, run on a local Postgres loaded with the same athlete. The month reviews' counts are computed by the server function, so only their screens were checked, with made-up responses.

The fake athlete:
- 5 program logs. Two program days fall on one date, and one program day spans two dates. One log was finished with nothing done, and one is in progress with a metcon result.
- 7 completed Engine sessions. Two are on one date, one is a time trial and one belongs to another program.
- One outside run.

**Looks right:**
- [x] Calendar:
  - A check mark on every trained date: program, Engine and the outside run. The date with only an empty log shows as scheduled only.
  - Legend reads Trained / Scheduled / Today, and only "days scheduled" is shown. Fine at phone width.
- [x] Analytics Overview: 11 total (4 program days + 7 Engine sessions), 10 in the last 30 days, and 4 days on this program (3 strength, 1 metcon, 1 skills). These are the expected values.
- [x] Program page: "Days trained 4" with no total and no bar.
- [x] Month in review, program: "9 days trained" with no "of N"; each week shows only its own count.
- [x] Month in review, Engine: the count alone, still worded "days completed" as decided; each week shows only its own count.
- [x] Month in review, no review for the month: "There is no review for that month." (A-9).
- [x] Engine dashboard: "Days trained 7". The past month reads "25% logged" and the current month "5% · week 1 of 4". The month's day list ticks only the logged positions and agrees with the card.

**Found:**
- [x] Program page Done badges and the week header's "x/4 logged" used finished logs, not the day-trained rule, so they disagreed with "Days trained".
  - **Decided (Matt, 2026-12-13):** switch both to the rule. A day is done when work was logged in it, finished or not.
  - **Done (2026-12-13):**
    - The Done badge, the week header, the month header (multi-month programs) and the week that opens the coach-note box all use the same set as "Days trained".
    - A day finished with nothing logged no longer shows Done. A day in progress with work logged does.
    - An in-progress day with nothing logged yet keeps its "x/y blocks" badge.
    - Also fixed: on older (non-v3) programs, a finished prose day has no saved blocks, so "Days trained" did not count it. It now counts it, as the calendar and the Overview already did.
    - Test: tests/pages/programDayDone.test.tsx, which fails on the old page.
  - **Next marker, decided (Matt, 2026-12-13):** Next points to the next day with no training logged.
  - **Done (2026-12-13):** a day marked finished with nothing logged is now Next.
    - Home and the program page share one helper (`trainedDayIds` in `src/lib/nextProgramDay.ts`), which now uses the day-trained rule, with finished prose logs counting on older programs.
    - The program page's badges, headers, Days trained and Next all read that same set.
    - Tests: tests/nextProgramDay.test.ts and tests/pages/programDayDone.test.tsx. The page-test fixture's logged days now carry logged sets.
- [x] Overview "Last 7 days: N workouts" counted every log, including one with nothing done, and its block-type counts included empty blocks. The day with only an empty log was listed under Recent workouts, though the calendar did not mark it trained.
  - **Decided (Matt, 2026-12-13):** match the rule.
  - **Done (2026-12-13):** "Last 7 days" counts only workouts with work logged, its block-type counts include only blocks with work, and Recent workouts lists only those workouts. A finished prose log still counts. The rule is the calendar's, computed in the same place.
- [x] The Overview total included Engine sessions, but nothing on the page said so.
  - **Decided (Matt, 2026-12-13):** add a label until the per-product breakdown is built.
  - **Done (2026-12-13):** "Total days trained" and "Last 30 days" each show "Programming + Engine" for an athlete with both products.
  - **Edge (resolved by the breakdown below):** the label followed entitlements, but the count follows data.
- [x] **Overview per-product breakdown.**
  - **Decided (Matt, 2026-12-13):**
    - Under each total, show the programming and Engine days, and each opens that product's detail.
    - Show a product by whether the athlete has days in it, not by what they subscribe to now.
    - With one product, show the total alone.
    - A lapsed product's days stay in the total and the split, and its link still opens its analytics so they can look back.
  - **Done (2026-12-13):**
    - The undeployed migration also returns `program_days_total`, `program_days_30d`, `engine_days_total` and `engine_days_30d`.
    - "Total days trained" and "Last 30 days" each show "Programming N · Engine M" when the athlete has days in both. Programming scrolls to Program progress (or Recent workouts when that section is not shown). Engine opens Engine Analytics.
    - With one product, no split and no label. This replaces the entitlement-based "Programming + Engine" label.
    - Browser-checked: both products, programming only, and lapsed Engine.
  - **Access 1, Engine Analytics: decided (Matt, 2026-12-13: "it makes them more likely to come back") and done.**
    - An athlete whose Engine access has lapsed, but who has at least one completed Engine session, can open Engine Analytics read-only to look back at their own sessions. The analytics menu shows "Your Engine history. Pick Engine back up to keep training." in place of the Dashboard link; the link opens the Engine page, which shows the subscribe screen.
    - Starting a workout, the dashboard and the training days stay gated. With no Engine sessions, the paywall shows as before.
    - Test: tests/pages/engineLookBack.test.tsx (the look-back case fails on the old page). Browser-checked: lapsed with history, lapsed without, subscriber.
  - **Access 2, programming analytics: decided (Matt, 2026-12-13) and done.**
    - The Analytics section of Calendar & Analytics (Overview and the Strength/Skills/Accessory/Metcons tabs) shows for a current programming subscriber or anyone with logged workouts. An athlete who drops programming and keeps Engine still sees their history there.
    - An Engine-only athlete who never logged a workout has the Calendar only (Matt: "No Overview for them").
    - Scheduling and starting program days still need programming. The calendar's own data load was never gated.
    - Test: tests/pages/programmingLookBack.test.tsx (the look-back case fails on the old page). Browser-checked: programming lapsed with Engine kept, Engine only with no logs, subscriber.
- [x] Wording: the Engine month card said "25% logged" and the month view "25% complete". **Decided (Matt, 2026-12-13):** both say "logged". **Done.**
- [x] Program page, a day in progress showed "1/0 blocks".
  - **Checked (2026-12-13):** real, on older (non-v3) programs, and not caused by today's changes.
    - The logger offers Save Block on every program, so a day can be in progress. The block total comes only from v3 blocks; older programs' block rows are deliberately no longer read, so the total was 0.
    - Today's Done change made it rarer, not more common.
  - **Decided (Matt, 2026-12-13):** with no total, show "In progress" with no count.
  - **Done.** Test: tests/pages/programDayDone.test.tsx (fails on the old page).
- [x] A stale comment in the Engine dashboard said the tile counts dates. Fixed.
- [x] Day changes, a weight above the member's max (from the review of PR #1105).
  - #1105 lowers any weight the change writer puts above the member's max to that max, and records it in the audit log. Nothing in the chat says so, so the member sees a weight they did not ask for.
  - **Decided (Matt, 2026-12-13):** when a weight is lowered, the coach's reply adds one line, e.g. "Back squat set to 285, your max is 287."
  - **Done.** Each changed block carries the weights that were lowered (movement, weight saved, max). The change report gives the coach a WEIGHTS LOWERED line, and the coach adds one short line per weight. Test: supabase/functions/_shared/day-writer_test.ts.
- [x] Day changes, a fixed daily draw of the 100 example workouts so they cache. **Decided (Matt, 2026-12-13): not done.** Changes are few, and follow-up chat questions do not reuse the change writer's cache, so the saving would be small.

**Not checked:** the live data (the migration is not deployed), the Overview before the migration, Engine Analytics views (group A changes), the leaderboard (admin only), editing or deleting entries, and the month-review list.

