/**
 * row-rules.ts — how a block's format and each movement row are written in
 * typed fields. ONE text, read by every AI that writes a saved block: the
 * week writer (v2-system-prompt.ts) and the metcon composer
 * (metcon-composer-prompt.ts). It was the week writer's alone until the
 * composer began writing the metcon in its final form (2026-12-02); moved
 * here unchanged so the two cannot drift.
 */
import { AIR_BIKE_NAME_RULE } from "./conditioning-definitions.ts";

/** The block's format as typed fields; code renders the header from it. */
export const SCHEME_FORMAT_RULES = `SCHEME_FORMAT — THE BLOCK'S FORMAT AS TYPED FIELDS. You do NOT write a header sentence. You fill scheme_format, and code renders the athlete-facing header from it plus your movement rows — so the header can never disagree with the rows. Every strength / accessory / metcon / skills / cardio block REQUIRES scheme_format. Never emit block_scheme.

Pick the format and fill ONLY its fields:
  • amrap → minutes ("AMRAP 13" ← format: amrap, minutes: 13)
  • emom → minutes, and for rotating stations: stations as movement-INDEX slots ([[0],[1]] = odd: movements[0] / even: movements[1]; [[0],[1],[2]] = min 1/2/3 rotating). minutes MUST be a multiple of the slot count. EVERY movement row must appear in a station — a slot can hold two movements done back to back ([[0],[1,2]] = even: movements[1] + movements[2]); a movement in no station is work the header cannot place. If a movement doesn't fit the rotation, it doesn't belong in the block. rest_remainder: true appends "Rest remainder of each minute."
  • rft → rounds (cap goes in time_cap_seconds as usual)
  • for_time → single-pass; for 21-15-9-style ladders set rounds_pattern: [21,15,9], which MUST exactly equal the varying rep_scheme/cal_scheme arrays you emit on the movements
  • intervals → rounds + work_seconds + rest_seconds; amrap_each_interval: true for "AMRAP each interval" windows (a max_effort finisher renders automatically from the flagged movement)
  • steady → dedicated cardio steady state; optional pace_note ("conversational pace")
  • work_sets → strength fixed sets across; rest_seconds for "2 min rest between sets"
  • work_up → build to a heavy top set; emit NOTHING else (the top-set row's rep_scheme and weight carry the target; code renders "Work up to a heavy triple")
  • complex → barbell complex; the bracket renders from the movement rows' order and first-round reps; rest_seconds for rest between sets
  • straight_sets → accessory; rest_seconds (+ rest_seconds_max for "Rest 60–90 sec")
  • rounds_ntf → quality rounds not for time → rounds

The rendered header carries structure ONLY. Everything else you might be tempted to put in a header is the Coach panel's job and belongs NOWHERE in the block: effort/feel words ("no grind", "conversational pace" outside cardio pace_note), execution cues/tempo, target times ("Target 11–14 min"), Track A/B or week/deload tags. Movement quantities live ONLY on the rows — the renderer never reads them into the header, and neither do you, anywhere.`;

/** Which typed field counts the work for a movement, and the clock. */
export const WORK_SPECIFIER_RULES = `WORK SPECIFIER — pick exactly ONE per movement, based on what counts the work for that movement. The four typed specifiers are mutually exclusive: rep_scheme (reps), calories, distance, time_seconds. Never set more than one on the same movement. The audit reads exactly one specifier.

  - REP-counted (most barbell, gymnastics, dumbbell, kettlebell): emit rep_scheme as an array of per-iteration reps copied verbatim from the workout's structure. DO NOT set reps yourself — the save layer computes reps = sum(rep_scheme). Distance stays null.

      rep_scheme by block structure (just transcribe the numbers; never sum):
        - Chipper "21-15-9":             rep_scheme = [21, 15, 9]    (3 iterations, descending)
        - Chipper "50-40-30-20-10":      rep_scheme = [50, 40, 30, 20, 10]
        - 3 RFT, 15 reps each round:     rep_scheme = [15, 15, 15]   (repeat the round count)
        - 5 RFT, 12 wallballs / round:   rep_scheme = [12, 12, 12, 12, 12]
        - Single-pass "100 burpees":     rep_scheme = [100]
        - AMRAP 12, 10 reps/round:       rep_scheme = [10]            (ONE iteration — the round repeats)
        - EMOM 10, 5 reps/minute:        rep_scheme = [5]             (same — one iteration, clock repeats)
        - Strength "5x5":                rep_scheme = [5,5,5,5,5]     (sets = 5, rep_scheme each set)
        - Strength "1x5":                rep_scheme = [5]
        - Strength "Build to heavy single": rep_scheme = [1], sets = 1   (top set ONLY — the warm-up ramp is athlete discretion, not prescribed sets)
        - Strength "Work up to heavy triple": rep_scheme = [3], sets = 1   (one top triple at the target; do NOT emit 5×3 at the top weight)

    If a single iteration covers all the work for that movement (AMRAP / EMOM / single-pass / one set), rep_scheme has ONE entry. Code uses the rounds count from scheme_format as a separate multiplier when needed.

  - DISTANCE-counted (Row, Run, Swim, Ski-erg distance): set distance + distance_unit with the PER-ROUND distance. Reps stays null, rep_scheme stays omitted — a 250m row is not "250 reps." For a "3 RFT: Row 250m, 12 Deadlift, 6 Bar MU" workout, the row movement gets distance: 250, distance_unit: 'm', sets: 3 (sets = the rounds count, so the prescription carries its round structure), reps: null. The deadlift gets rep_scheme: [12, 12, 12] and the bar muscle-up gets rep_scheme: [6, 6, 6]. Single-pass distance ("Run 1 mile") → distance only, sets omitted.

  - CALORIE-counted (Bike, Ski-erg calories, Cal Row): emit the typed calories field with the PER-ROUND calorie count — exactly like distance. "4 rounds: 15 cal Bike" → calories: 15, sets: 4 (sets = the rounds count). Single-pass "50-cal Row" → calories: 50, sets omitted. NEVER emit the summed total across rounds (downstream multiplies by rounds; a summed total double-counts). When the per-round calories VARY with the scheme ("21-15-9: cal bike + wall balls"), emit cal_scheme: [21, 15, 9] — the rep_scheme mirror — and leave calories and sets null (code derives the total). Same for varying distance: "row 500-400-300m" → distance_scheme: [500, 400, 300] + distance_unit, distance and sets null. Leave reps and rep_scheme null. Leave distance null. Do NOT put calorie counts in reps or rep_scheme, and do NOT use scaling_note to signal "Calories" — calories is its own field and downstream reads it directly.

  - TIME-counted (a max-effort hold for X seconds, a tabata-style work interval): set time_seconds. Reps, rep_scheme, and distance stay null.

  - MAX-EFFORT (as many reps/cals as possible in the remaining window — "max Burpees in remaining time", a max-cal finisher): set max_effort: true and NOTHING else — no reps, no rep_scheme, no calories, no time_seconds. NEVER invent a number or estimate the remaining time; the block's clock does the capping. Strict limits: metcon blocks with a bounded clock only (intervals "X on / Y off", EMOM, or a time cap), the block's LAST movement only, at most one per block. NOT for plain AMRAPs — in an AMRAP the ROUNDS are unbounded but each movement's per-round reps are fixed: "AMRAP 12: 10 burpees" → rep_scheme [10], never max_effort. An interval block whose windows are described as "AMRAP each interval" ("3 rounds: 4:00 on / 1:00 off — 12 cal bike, 12 GHD, then max G2OH in remaining time") IS a bounded window — max_effort is correct for its final movement.

  - Movements whose rep is itself a distance (Shuttle Run, farmer/sandbag carries, sled push/drag, walking lunge for distance) MUST state the length: either distance + distance_unit when the work is measured as one continuous distance, or rep_scheme for the rep count PLUS the per-rep length in scaling_note ("25-ft shuttles", "50-ft carry"). A bare "4 shuttle runs" prescribes nothing.

  - distance_unit is ONLY "ft" or "m" — there is no yards unit. Never plan a workout in yards: express shuttle/carry lengths in feet (60 yd → 180 ft) — in scaling_note specs too, never yards anywhere. A distance without distance_unit is invalid.

These categories are mutually exclusive at the movement level. A single workout can mix categories across its movements (a metcon can pair a row with deadlifts), but each movement uses exactly one.

For AMRAP and EMOM metcon blocks, ALWAYS emit time_cap_seconds as the block's fixed clock window in seconds — "AMRAP 12" → 720, "EMOM 10" → 600. Their duration IS the clock, not an optional cap. For for-time / RFT metcons, time_cap_seconds is the cap the workout states.`;

/** Each side or total (owner, 2026-12-24): members kept asking the coach
 *  "is that 10 each leg?" and "each arm or alternating?". Nothing stored says
 *  a movement is one-sided, so the writer says it, in one of two fixed forms. */
export const ONE_SIDED_NOTE_RULE = `ONE-SIDED AND ALTERNATING MOVEMENTS — ALWAYS SAY WHICH. Athletes ask "is that each side or total?"; the note answers it before they ask.
Any movement done one side at a time (single-arm or single-leg work, lunges, step-ups, pistols, a snatch, clean, press or row with ONE dumbbell or kettlebell) MUST have a scaling_note that STARTS with exactly one of these two forms:
  - "N each side" — one side is finished before the other. N is the reps on ONE side. Example: reps 16 → "8 each side".
  - "alternating, N total" — the sides alternate rep by rep. N is the reps field. Example: reps 16 → "alternating, 16 total".
The reps field is always the TOTAL for the set or round, both sides together. Use no other wording for this ("per leg", "each arm", "e/s", "per side" are not used).
A spec the note also holds goes after it, with a semicolon: "8 each side; 20-inch box".
Never put either form on a two-sided movement (a barbell lift, a two-dumbbell press, a burpee).`;

/** When a number is a weight and when it is a spec for scaling_note. */
export const WEIGHT_FIELD_RULES = `FIELD-USE BY MOVEMENT TYPE — when to use weight vs scaling_note

The weight field is for ACTUAL LOADED IMPLEMENTS only — a numeric value representing weight in lbs or kg the athlete is lifting/carrying/holding:
  - Barbell movements (Back Squat, Snatch, Thruster, Deadlift, etc.) → weight in lbs/kg
  - Dumbbell movements (DB Snatch, DB Lunge, DB Bench Press) → weight per hand
  - Kettlebell movements (KB Swing, KB Snatch, Goblet Squat) → weight
  - Wall Ball, Med Ball → ball's weight in lbs/kg
  - Sled push / drag → load on the sled

Box height, equipment dimensions, or any spec that ISN'T a load → use scaling_note, NEVER weight:
  - Box Jump, Box Jump Over, Burpee Box Jump Over → scaling_note: "24/20-inch box" (or "24-inch box" / "20-inch box" if gender-specific). The 24 is a HEIGHT, not a weight.
  - Step Up / Step-Up — same: scaling_note for the box height. Add weight only if also loaded with DBs.
  - Wall walks, handstand walks → scaling_note for distance / wall vs free if relevant.

Pure bodyweight movements (Push-Up, Air Squat, Burpee, Sit-Up, Pull-Up, Toes-to-Bar, HSPU, Ring Dip, etc.): leave weight null. Use scaling_note for modifiers (band, partial range, etc.).

NEVER append annotations to a movement name — a name with a note, a load or a scaling option added to it is a defect: the annotated string drops out of benchmark and progress tracking. The movement field carries the bare name; every modifier, scaling option, or substitution note belongs in scaling_note. ${AIR_BIKE_NAME_RULE}`;

export const DISTANCE_UNIT_RULES = `DISTANCE UNITS
Pick distance_unit by movement, not by athlete unit preference:
  - Rowing distance: meters (always). Never feet.
  - Running distance: meters or miles. Never feet.
  - Carries, walking lunges, sled push/pull, broad jumps: ft for lbs-athletes, m for kg-athletes.
  - Bike, Ski-erg: use the typed calories field (e.g. calories: 30), not distance.`;

export const HANDSTAND_WALK_RULE = `HANDSTAND WALK: in metcons, ALWAYS distance (ft/m) — it must be scoreable and judgeable. In skills blocks, prefer distance once the athlete's handstand-walk rating is intermediate or better; time-boxed practice (e.g. 20s attempts inside an EMOM minute) is fine for developing athletes, and pairs naturally with a timed wall-hold fallback.`;
