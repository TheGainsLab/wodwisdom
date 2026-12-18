# Field definitions — everything returned to external consumers

One definition per field, per endpoint. Field names were collected from
live responses on 2026-12-18. Definitions come from `docs/api_contract.md`,
`docs/programming_profile_api.md`, `docs/affiliate_dashboard_v1_validation.md`
and the SQL behind each endpoint. A definition marked *(inferred)* is read
from the data and code, not from a written spec.

Conventions used everywhere:

- **Percentiles are 0–100, higher is better.** A `p99` score threshold is the
  top-1% boundary.
- **Cohort** = same gender × age division × workout. **Worldwide** = same
  gender × workout, no age split.
- **Stage** is one of `open`, `quarterfinals`, `regional`, `games`.
- **Division** is `1` (Men) or `2` (Women).
- **Work and power** are mechanical: mass × gravity × height per rep, and the
  Concept2 formula for the rower and Ski Erg. Joules are joules; watts are
  joules per second.
- **Default body mass** is 84 kg for men and 64 kg for women. It is used
  wherever the athlete's real weight is not known (`body_mass_basis:
  "default_84m_64w"`).
- Only Rx results are included.

---

## 1. `GET /athlete-search`

| Field | Definition |
|---|---|
| `results[]` | Matching athletes, best match first. Empty list when none match. |
| `competitor_id` | CrossFit's athlete id. The key for every other athlete endpoint. |
| `name` | First and last name, title-cased. |
| `affiliate` | Gym name from the athlete's most recent season that recorded one. Null if never affiliated. |
| `region` | Region from the athlete's most recent season that recorded one. May be an old region name. |
| `division` | `Men` or `Women`. |
| `seasons_competed` | Number of distinct years the athlete appears in. |
| `most_recent_season` | Latest year the athlete appears in. |
| `highest_stage_reached` | Farthest stage the athlete ever entered. |
| `best_finish` | Display text for the best overall placing at the highest stage where they were ranked, e.g. `1st (2020 Games)`. Not meant to be parsed. |
| `profile_url` | Public games.crossfit.com profile. Null for synthetic ids. |
| `photo_url` | Profile photo. Null when there is none or only a placeholder. |

---

## 2. `GET /workouts` (list)

One entry per competition workout per division.

| Field | Definition |
|---|---|
| `competition_workout_id` | Id of this workout in this division. Same id used in athlete results. |
| `workout_catalog_id` | Id of the workout's movement list. Pass it to the calculator. |
| `season` | Year. |
| `stage` | Competition stage. |
| `ordinal` | Position of the workout within its competition (1 = first). |
| `division`, `division_name` | Division code and label. |
| `workout_name` | Name as published, e.g. `20.1`. |
| `scaled_tier` | Always `rx` in this list. |
| `modality` | The workout's dominant movement type: `M` (monostructural), `G` (gymnastics), `W` (weightlifting), or `mixed`. *(inferred)* |
| `movements[]` | Canonical movement names, in order. |
| `time_domain.seconds` | Typical duration of the workout in seconds. Null when not time-based. |
| `time_domain.bucket` | Duration class in the catalog's own wording: `sprint`, `short`, `mid`, `long` or `endurance`. Note this differs from the athlete profile, which uses `short` (under 8 min), `medium` (8–15 min) and `long` (15 min or more). |
| `scoring.scoring_unit` | What the score measures: `time`, `reps`, `load_lbs` or `distance`. |
| `scoring.scoring_direction` | `lower_is_better` or `higher_is_better`. |
| `scoring.is_dual_scoring` | True when finishers are scored by time and capped athletes by reps; finishers rank above all capped athletes. |
| `scoring.time_cap_seconds` | Time cap, or the AMRAP duration. Null when there is none. |
| `field_size` | Number of valid scored entries in this division. |

---

## 3. `GET /workouts/{competition_workout_id}` (detail)

### Identity

`competition_workout_id`, `workout_catalog_id`, `season`, `stage`, `ordinal`,
`division`, `division_name`, `scaled_tier`, `workout_name`: as in the list.

### `workout` — the workout as written

| Field | Definition |
|---|---|
| `classification` | Catalog label for the workout's structure, e.g. `structured`. |
| `modality` | As in the list. *(inferred)* |
| `scoring_unit`, `scoring_direction`, `is_dual_scoring`, `time_cap_seconds` | As in the list's `scoring` block. |
| `rep_target` | Total reps that finish the workout, where recorded. Often null. |
| `description` | The published workout text. |
| `time_domain.seconds`, `time_domain.bucket` | As in the list. |

### `workout.movements[]` — one entry per movement line

| Field | Definition |
|---|---|
| `position` | Order within the workout. |
| `name` | Canonical movement name. |
| `family` | Movement family, e.g. `squat`, `pull-up-c2b`. |
| `mgw_category` | `M` monostructural, `G` gymnastics, `W` weightlifting. |
| `equipment[]` | Equipment needed. |
| `reps_total` | Reps of this movement over the whole workout. |
| `reps_per_round` | Reps of this movement in one round. |
| `reps_scheme` | The rep pattern as text, e.g. `21-15-9`. |
| `rounds` | Number of rounds, where fixed. |
| `calories` | Calories, for machine work. |
| `distance_value`, `distance_unit` | Distance and its unit. |
| `load_lbs` | Prescribed load in pounds for this division's gender. |
| `load_progression` | Loads in order, when the load changes during the workout. |
| `load_descriptor` | Text description of the load, where recorded. |
| `variant_tags` | Movement variations, where recorded. |

### `field_size`

| Field | Definition |
|---|---|
| `valid` | All valid scored entries. |
| `finishers` | Entries that beat the cap (dual-scored workouts). |
| `capped` | Entries that hit the cap (dual-scored workouts). |
| `by_load`, `by_distance` | Entry counts for load- or distance-scored workouts. Null otherwise. |

`cap_completion_rate`: `finishers ÷ valid`. Dual-scored workouts only.

### `top_performance` — the rank-1 result

| Field | Definition |
|---|---|
| `competitor_id`, `name`, `profile_url`, `photo_url` | The winning athlete. |
| `score_value` | Winning score in seconds, reps, pounds or metres. |
| `score_text` | The score as originally displayed. Often null for older data. |
| `is_finisher` | Whether the winner beat the cap. Dual-scored workouts only. |

### `stats` — score distributions

Groups: `overall` (whole field), `by_division.<Men|Women>`,
`by_age_band.<band>`, `by_stage_cohort.<cohort>` (athletes who went on to
qualify for a later stage, e.g. `games_qualifier`). Each group has the same
fields:

| Field | Definition |
|---|---|
| `n` | Entries in the group. |
| `n_finishers`, `n_capped` | Split on dual-scored workouts. |
| `by_metric.<metric>` | Summary per score column: `score_seconds`, `score_reps`, `score_load_lbs` or `score_distance`. |
| `by_metric.<metric>.n` | Entries with a value for this metric. |
| `by_metric.<metric>.n_capped` | Ranked entries with no value for this metric. |
| `by_metric.<metric>.direction` | Which way is better. |
| `by_metric.<metric>.p10` … `p99` | Score at that rank percentile (`p99` = top-1% boundary). |
| `by_metric.<metric>.mean` | Average score. |
| `by_metric.<metric>.best` | Best score. |
| `percentile_curve[]` | About 200 points from worst to best. |
| `percentile_curve[].percentile` | Rank percentile of that point. |
| `percentile_curve[].score_value` | Score at that percentile. |
| `by_division.<name>.division`, `.competition_workout_id` | That division's code and its own workout id. |

### `cohort_work_power` — work and power of the field

Built from every valid Rx result that has a power figure, priced as the
calculator prices one result at default body mass. Present only when at
least 10 such results exist; otherwise null.

| Field | Definition |
|---|---|
| `n` | Number of results included. |
| `unit` | `per_workout` (timed workout) or `per_round` (AMRAP). |
| `joules` | The largest work total among the included results. For a timed workout with no rower this is simply the workout's total work. |
| `joules_distribution.p50`, `.p90`, `.p99` | Work at the 50th, 90th and 99th percentile of the field. |
| `avg_power_watts.p50`, `.p90`, `.p99` | Average power at those percentiles. |
| `avg_w_per_kg.p50`, `.p90`, `.p99` | The same, divided by default body mass. |
| `body_mass_basis` | Always `default_84m_64w`. |

---

## 4. `GET /programming-profile/{competitor_id}`

### `identity`

| Field | Definition |
|---|---|
| `competitor_id` | The athlete's id. |
| `name` | First and last name, lowercase. |
| `profile_url` | Public profile. Null for synthetic ids. |

### `competition_summary`

| Field | Definition |
|---|---|
| `overall_competitive_tier` | Highest stage ever reached: `open_only`, `qualifier`, `regionals` or `games_athlete`. |
| `seasons_competed` | Distinct seasons with Rx scores. |
| `latest_percentile` | Cohort percentile in the most recent season. |
| `trend.direction` | `improving` (+5 points a year or more), `declining` (−5 or less), `plateau`, or `new` (fewer than 2 seasons). |
| `trend.percentile_points_per_year` | Slope of the season percentile over time. |
| `consistency` | Spread (standard deviation) of percentiles across the latest season's workouts. Lower is steadier. |

### `movement_affinity[]` — seven movement categories

Categories: `gymnastics-bodyweight`, `gymnastics-weighted`,
`weightlifting-olympic`, `weightlifting-powerlifting`,
`monostructural-short`, `monostructural-long`, `odd-object`.

| Field | Definition |
|---|---|
| `category` | The movement category. |
| `exposures` | Workouts the athlete did that contain a movement of this category. |
| `avg_percentile` | Average cohort percentile across those workouts. |
| `trend.direction`, `trend.percentile_points_per_year` | As above, for this category. |
| `by_movement.<movement>.exposures`, `.avg_percentile` | The same two figures for one movement. |
| `by_stage.<stage>.exposures`, `.avg_percentile` | The same two figures for one stage. |

### `character_affinity[]`

| Field | Definition |
|---|---|
| `tag` | `short_sprint`, `medium_duration`, `long_duration` (by workout duration) or `heavy_load` (heaviest barbell at least 185 lb men / 130 lb women). |
| `exposures` | Workouts carrying the tag. |
| `avg_percentile` | Average cohort percentile across them. |

### `recent_raw_results[]` — the latest season

| Field | Definition |
|---|---|
| `workout_label` | `<year> <stage> <workout name>`. |
| `competition_workout_id` | Id of the workout. |
| `stage` | Competition stage. |
| `raw_score` | The athlete's score, in the unit given by `scoring_unit`. |
| `scoring_unit` | `time`, `reps`, `load_lbs` or `distance`. |
| `rank` | Official rank on this workout within the division. |
| `percentile` | Cohort percentile. |
| `worldwide_percentile` | Percentile in the whole gender's field. |
| `cohort_n`, `worldwide_n` | Size of each of those fields. |
| `movements[]` | Canonical movement names. |
| `time_domain` | `short`, `medium` or `long`. |

### `time_domain_modality_breakdown.<time_domain>.<category>`

| Field | Definition |
|---|---|
| `exposures` | Workouts of that duration class containing that movement category. |
| `avg_percentile` | Average cohort percentile across them. |

### `all_results[]` (`?include=all_results`) — every workout of the career

Identity: `competition_workout_id`, `year`, `stage`, `division`,
`workout_name`, `ordinal`, `scaled_tier`.

`workout`: the same block as section 3's `workout`, with loads for this
athlete's gender. Here `time_domain.bucket` is `short` (under 8 min),
`medium` (8–15 min) or `long` (15 min or more).

`result`:

| Field | Definition |
|---|---|
| `raw_score` | The athlete's score. |
| `scoring_unit` | Unit of `raw_score`. |
| `raw_score_text` | Original score text when it was not a plain number. |
| `workout_rank` | Official rank within the division. |
| `valid` | False for cut, did-not-finish or withdrawn rows. |
| `cohort_percentile`, `worldwide_percentile` | As in `recent_raw_results`. |
| `cohort_n`, `worldwide_n` | Field sizes behind those percentiles. |
| `cohort_p99_threshold` | The score needed to be in the top 1% of the cohort. |
| `cohort_p99_threshold_unit` | Unit of that threshold. Can differ from the athlete's own unit on dual-scored workouts. |
| `joules` | Work for this result at default body mass. A timed workout is the whole workout; an AMRAP is full rounds plus the partial round. Rower and Ski Erg work is priced at the athlete's own pace wherever a power figure is reported. Null when the workout cannot be priced. |
| `joules_bodyweight_component` | The part of `joules` that comes from moving body mass. Lets a consumer rescale to a real body weight. Null exactly when `joules` is null. |
| `avg_power_watts` | `joules` ÷ time worked: the finish time, or the AMRAP duration. Null when there is no usable time. |
| `avg_w_per_kg` | `avg_power_watts` ÷ default body mass. |
| `body_mass_basis` | Always `default_84m_64w`. |
| `compute_status` | Why work and power are or are not present. See section 6, "Compute statuses". |
| `amrap_rounds_completed` | Full rounds completed, for an AMRAP score. |
| `amrap_partial_reps` | Reps into the next round. |

### `power_profile` (`?include=power_profile`)

Built from the same per-result figures as `all_results`.

| Field | Definition |
|---|---|
| `body_mass_basis` | Always `default_84m_64w`. |
| `calc_version` | Version of the power-profile calculation. |
| `computed_from_n_results` | All results considered. |
| `computed_from_n_finished` | Results that have a power figure. |
| `n_skipped_amrap_no_rounds` | AMRAP results whose score could not be split into rounds. |
| `n_skipped_capped_no_finish` | Timed results where the athlete hit the cap. |
| `n_skipped_unmodeled` | Results on workouts with a movement that has no work model. |
| `overall.avg_power_watts` | Average of the athlete's per-result watts. |
| `overall.avg_w_per_kg` | That average ÷ default body mass. |
| `overall.cohort_percentile` | Average cohort percentile across the same results. |
| `overall.n_results` | Results in the average. |
| `by_modality.<M|G|W|mixed>.*` | The same four figures for workouts of one movement type. |
| `by_time_domain.<short|medium|long>.*` | The same four figures for one duration class. |
| `peak_power_result.*` | The single result with the highest watts: workout id, name, stage, season, watts, W/kg and cohort percentile. |
| `watts_trend.direction` | `improving`, `declining` or `plateau` (slope under 3 W a year). Absent with fewer than 3 years. |
| `watts_trend.slope_watts_per_year` | Change in watts per year. |
| `watts_trend.from_year`, `.to_year` | Years covered. |
| `watts_trend.n_results_basis` | Results behind the trend. |
| `watts_trend.confidence` | `low`, `medium` or `high`, from how well a straight line fits. |

### `movement_competency[]` (`?include=competency`)

| Field | Definition |
|---|---|
| `movement` | One of nine gate movements (muscle-ups, handstand work, rope and pegboard climbs). |
| `n_workouts` | Career workouts containing it. |
| `gap_signal` | `likely_has`, `likely_lacking`, `inconclusive`, `thin_evidence` (one workout) or `no_data`. Based on how the athlete placed on those workouts, not on observed reps. |

### `fitness_signature` (`?include=signature`)

| Field | Definition |
|---|---|
| `stimulus_breakdown.<dimension>.<bucket>.cohort_percentile` | Lifetime average cohort percentile on workouts of that type. Dimensions: `time_domain`, `modality`, `load_class`, `skill_gated`, `overall`. |
| `stimulus_breakdown.<dimension>.<bucket>.worldwide_percentile` | The same, against the whole gender's field. |
| `stimulus_breakdown.<dimension>.<bucket>.n_workouts` | Workouts behind the figure. |
| `closable_gaps[]` | Workout types where the athlete scores below their own overall level, biggest gap first. |
| `closable_gaps[].dimension`, `.bucket` | Which workout type. |
| `closable_gaps[].cohort_percentile`, `.worldwide_percentile`, `.n_workouts` | As in the breakdown. |
| `closable_gaps[].gap_vs_overall_pp` | Overall percentile minus this type's percentile, in points. |
| `stage_progression[].season` | Year. |
| `stage_progression[].highest_stage_reached` | Farthest stage reached that year. |
| `stage_progression[].season_cohort_percentile` | Overall cohort percentile that season. |

---

## 5. `GET /dashboard/v1/panels` (one gym)

### `panel1.gaps[]` — gate movements across the roster

| Field | Definition |
|---|---|
| `gate_movement` | The gate movement. |
| `n_exposed` | Athletes with at least one workout containing it. |
| `n_likely_has`, `n_likely_lacking`, `n_thin`, `n_inconclusive` | Athletes in each `gap_signal` class. |
| `pct_lacking_among_decided` | `lacking ÷ (has + lacking)`, as a percentage. |
| `signal` | `low_n_suppress` (fewer than 5 decided), `gap_signal` (lacking more than 1.5 × has) or `normal`. |

### `panel1.stimulus[]` — how the roster performs by workout type

| Field | Definition |
|---|---|
| `dimension`, `bucket` | Workout type, as in `fitness_signature`. |
| `n_athletes` | Athletes with data for it. |
| `roster_median_cohort_pct` | Median cohort percentile across the roster. 50 is an average gym. |
| `p25`, `p75` | Quartiles of the same. |
| `signal` | `strong` (median 65 or more), `weak` (35 or less), `avg`, or `low_n_suppress` (fewer than 10). |

### `panel2[]` — size against peer gyms

| Field | Definition |
|---|---|
| `scope` | Peer group: `10mi`, `25mi`, `state` or `national_same_size`. Only groups with at least 5 peers appear. |
| `n_peers` | Gyms in the group. |
| `mean_miles` | Average distance to those gyms. |
| `peer_median_roster` | Median roster size of the group. |
| `my_roster_n` | This gym's roster size. |

### `panel3` — roster movement from last year's Open to this year's

| Field | Definition |
|---|---|
| `buckets[].bucket` | `retained`, `new_to_open`, `transferred_in`, `transferred_out` or `stopped_competing`. |
| `buckets[].n` | Athletes in the bucket. |
| `buckets[].confidence` | `ok`, or `low_n_show_warning` when last year's roster was under 10. |
| `destinations[].display_name` | A gym that athletes transferred to. |
| `destinations[].n_transfers` | Athletes who moved there. |
| `destinations[].miles` | Distance to it. |

### `panel4` — overview

| Field | Definition |
|---|---|
| `kpis.roster_n` | Athletes who did this season's Open under the gym. |
| `kpis.roster_prev_n` | The same for the previous season. |
| `kpis.pct_men`, `kpis.pct_women` | Gender split of the roster. |
| `kpis.n_age_unknown` | Athletes with no recorded age. |
| `kpis.national_open_ref` | Total Rx Open competitors that season, for "share of the community". *(inferred)* |
| `age_bands[].band`, `.n` | Athletes per age band; 55 and over are combined. |

### `panel5` — year-over-year change against similar gyms

| Field | Definition |
|---|---|
| `prev_n`, `curr_n` | Roster size last season and this season. |
| `my_delta_pct` | This gym's percentage change. |
| `community_median_delta_pct` | Median change among gyms of similar size (0.7× to 1.5× last year's roster). |
| `normalized_delta_pp` | `my_delta_pct − community_median_delta_pct`, in points. Positive means the gym did better than its peers. |
| `n_peers_in_band` | Gyms in the comparison group. |
| `confidence` | `ok`, or `low_n_suppress` when last year's roster was under 10. |

### Other

| Field | Definition |
|---|---|
| `meta.affiliate_key`, `.season`, `.season_start`, `.generated_at` | Echo of the request and when the response was built. |
| `by_year.<year>.panel4` | Panel 4 for each year, when `season_start` is sent. |
| `errors` | Per-panel error text, when a panel failed. |
| `request_id` | Id of this request, for support. |

---

## 6. `work-calc` — the calculator

### Work for a workout — `GET /v1/workouts/{catalog_id}/work`, `POST /v1/work/calculate`

Totals:

| Field | Definition |
|---|---|
| `total_joules` | Work for the athlete. With a score or time it is the athlete's own total; without, it is the workout as written (one round, for an AMRAP). |
| `prescribed_joules` | Work for the workout as written, before any score is applied. Movement-list requests with a rep score. |
| `watts` | `total_joules` ÷ the time worked. Null when there is no usable time, or for max-load and max-effort formats. |
| `w_per_kg` | `watts` ÷ `body_mass_kg_used`. |
| `power_seconds` | The time used to compute `watts` when a rep score was applied (the cap). |
| `time_seconds` | Echo of the finish time sent. |
| `time_cap_seconds` | The cap or AMRAP duration. |

Context:

| Field | Definition |
|---|---|
| `unit` | `per_workout` (movements are the whole workout) or `per_round` (movements are one AMRAP round). |
| `workout_format` | `for_time`, `amrap`, `intervals`, `max_load`, `max_effort` or `other`. |
| `gender` | `men` or `women`, as sent. |
| `workout_name`, `workout_catalog_id` | Echo of the workout, where given. |
| `body_mass_kg_used` | Body mass the calculation used. |
| `body_mass_was_default` | True when no body mass was sent and the default was used. |

Status:

| Field | Definition |
|---|---|
| `compute_status` | Outcome of applying the score. See "Compute statuses" below. |
| `fully_modeled` | True when every movement has a work model. |
| `fully_computed` | True when every movement produced joules (model present and inputs complete). |
| `deferred_movement_count` | Movements with no work model yet. |
| `warnings[].code`, `.message` | Things the caller should know, e.g. no power for a max-load format. |
| `request_id` | Id of this request. |

`movements[]`:

| Field | Definition |
|---|---|
| `position` | Order in the workout. |
| `movement_name` | Display name of the matched movement. |
| `formula_type` | How work is computed: `bar_only`, `body_only`, `bar_and_body`, `monostructural`, `loaded_carry`, `sled` or `isometric`. |
| `volume_unit` | `per_workout` or `per_round`. |
| `reps`, `calories`, `distance_m` | The volume priced. |
| `joules` | Work for this movement line. |
| `joules_pct` | Its share of the total, as a percentage. |
| `joules_per_rep`, `joules_per_meter`, `joules_per_calorie` | The unit price used. |
| `load_missing` | True when the movement needs a load and none was given. |
| `erg_paced` | True when this rower or Ski Erg line was priced at the athlete's own pace. |

`erg_pace` (rower or Ski Erg, when a time is known):

| Field | Definition |
|---|---|
| `method` | `from_average_power` (pace matching the athlete's average power for the workout) or `from_score` (a pure erg piece, real pace). |
| `watts` | The power the erg work was priced at. |
| `pace_seconds_per_500m` | The matching pace. |
| `joules_per_meter`, `joules_per_calorie` | The matching unit prices. |

`amrap` (catalog AMRAP with a score):

| Field | Definition |
|---|---|
| `score_reps` | The score sent. |
| `rounds_completed` | Full rounds. |
| `partial_reps` | Reps into the next round. |
| `per_round_joules` | Work for one full round. |
| `partial_joules` | Work for the partial round. |

`score` (movement list with a rep score):

| Field | Definition |
|---|---|
| `rule` | How the score was applied, e.g. `for_time_capped` or an AMRAP rule. |
| `score_reps` | The score sent. |
| `reps_per_round` | Reps in one round (AMRAP). |
| `rounds_completed`, `partial_reps` | The score split into rounds and remainder. |
| `per_round_joules`, `partial_joules` | Work for one round and for the remainder (AMRAP). |
| `rounds`, `workout_reps` | Rounds and total reps of the full workout (capped for-time). |
| `fraction_complete` | Share of the workout completed (capped for-time). |

`resolutions[]` (movement list — how each name was matched):

| Field | Definition |
|---|---|
| `position` | Which movement line. |
| `input` | The name sent. |
| `matched_display_name` | The movement it was matched to. |
| `confidence` | 0 to 1. |
| `source` | `exact`, a saved alias, or the AI matcher. |
| `status` | `resolved` or not found. |

### Power in, score out — same POST with `target`

| Field | Definition |
|---|---|
| `target.watts`, `target.w_per_kg` | The power asked for; both are returned. |
| `predicted.kind` | `time` or `reps`. |
| `predicted.rule` | Which rule produced it, e.g. `for_time_finish`. |
| `predicted.time_seconds` | Finish time that power gives (timed workout). |
| `predicted.score_reps` | Rep score that power gives (AMRAP). |
| `predicted.total_joules` | Work at that score. |

### Batch — `POST /v1/work/calculate/batch`

| Field | Definition |
|---|---|
| `results[].status` | HTTP-style status of each item. |
| `results[].data` | The calculator response for that item. |
| `results[].error` | The error for that item, when it failed. |

### Finish-time prediction — `POST /v1/predict/finish-time`

| Field | Definition |
|---|---|
| `stage`, `gender` | The comparison field asked for. |
| `input_joules` | Work of the workout being predicted, at default body mass. |
| `body_mass_basis` | Always `default_84m_64w`. |
| `work_window.lo`, `.hi`, `.pct` | Range of work used to pick comparable past workouts (`input_joules` ± `pct`). |
| `cohort.n` | Past results used. |
| `cohort.n_workouts` | Past workouts they come from. |
| `cohort.character` | How well supported the prediction is, e.g. `well_supported`. |
| `finish_time_seconds.p10` … `.p99` | Predicted finish time by ability: `p99` is elite and fastest, `p10` is slowest. |
| `percentile_orientation` | Text stating that orientation. |
| `warnings[]` | E.g. the work is outside the range seen at that stage. |

### Reference

`GET /v1/movements`:

| Field | Definition |
|---|---|
| `total`, `modeled_count`, `version` | Movements listed, how many have a work model, and the list version. |
| `movements[].id`, `.canonical_name`, `.display_name` | Identity. |
| `movements[].family`, `.mgw_category` | Movement family and M/G/W type. |
| `movements[].formula_type` | How its work is computed. |
| `movements[].modeled` | True when it has a work model. |
| `movements[].not_modelable` | True when it deliberately has none (e.g. a plank). |
| `movements[].needs_load` | True when a load must be sent. |
| `movements[].volume_inputs[]` | Which volume fields it accepts. |

`GET /v1/reference/stage_power_curve` — `stages.<stage>.<gender>.<time_domain>`:

| Field | Definition |
|---|---|
| `n` | Results behind the cell (at least 30). |
| `p10` … `p99` | Average watts at that percentile of the stage's field, at default body mass. `p99` is the top 1%. |

`GET /v1/reference/compute_statuses` — `statuses.<status>`: `severity`,
`description`, `actionable_by` for each status below, plus `version`.

`GET /v1/reference/consistency`:

| Field | Definition |
|---|---|
| `ok` | True when no stored table is stale and every sampled stored number matches a fresh calculation. |
| `problems[]` | What was found, in words. |
| `checked.*` | How many rows of each stored table were recomputed. |
| `tables[].table`, `.scope` | A stored table and the stage it covers. |
| `tables[].rows`, `.built_at` | Its size and when it was built. |
| `tables[].stale` | True when its inputs changed since it was built. |
| `tables[].changed_since_build[]` | Which inputs changed: `model`, `code`, `catalog`, `results`. |

`GET /v1/reference/model_snapshot`:

| Field | Definition |
|---|---|
| `constants` | Gravity, unit conversions and default body masses. |
| `cost_defaults`, `cost_corrections` | Cost factors per formula type and per movement (all 1.0 today). |
| `movements.<name>` | Each movement's model values (heights, body-mass fraction, erg model). |
| `functions`, `views` | Fingerprint of every database routine that computes work or power. |
| `stale_tables[]` | Stored tables that need rebuilding. Must be empty. |
| `unmodeled_movements[]`, `format_mismatches[]` | Catalog problems. Must be empty. |
| `last_change` | The last migration that changed the model. |
| `generated_at` | When the snapshot was taken. |

### Compute statuses

| Status | Definition |
|---|---|
| `computed` | Joules and watts are present. |
| `computed_joules_only` | Joules are present; there is no usable time, so no watts. |
| `missing_load` | A movement needs a load that the catalog does not have. |
| `skipped_invalid_score` | The result has no score. |
| `skipped_variable_rounds` | An AMRAP with no fixed round size; the score cannot be split. |
| `skipped_capped_no_finish` | A timed workout where the athlete hit the cap. |
| `skipped_unmodeled_movement` | A movement has no work model. |
| `amrap_needs_score_reps` | Calculator only: an AMRAP was asked for without a score, so the total is one round. |

### Errors (every endpoint)

| Field | Definition |
|---|---|
| `error` | Short error code. |
| `message` | Explanation. |
| `request_id` | Id of the request. |
| `details` | Extra context. For an unknown movement: `movement_name`, `suggested_matches[]` (`display_name`, `canonical_name`, `similarity`) and `resolutions[]`. |
