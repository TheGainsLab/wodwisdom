// The Engine day's "Workout Details" rows are built by the server
// (supabase/functions/_shared/engine-day-rows.ts, tested there) and drawn by
// the day page. The browser keeps only the shape of a row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the live timer shows the goal the server wrote for the part; the browser looks nothing up', () => {
  const page = readFileSync(new URL('../src/pages/EngineTrainingDayPage.tsx', import.meta.url), 'utf8');
  assert.ok(page.includes("machineAnswer?.part_goals?.[segIndex]"));
  assert.ok(!page.includes('workRowAt'));
  const lib = readFileSync(new URL('../src/lib/engineBreakdown.ts', import.meta.url), 'utf8');
  assert.ok(!lib.includes('export function'));
});

test('the browser builds no rows and does no sums on them', () => {
  const lib = readFileSync(new URL('../src/lib/engineBreakdown.ts', import.meta.url), 'utf8');
  assert.ok(!lib.includes('export function buildBreakdown'));
  assert.ok(!lib.includes('export function breakdownLines'));
  assert.ok(!/Math\.round|\* 60|\/ 60/.test(lib));
});

test('the day page draws the server\'s rows and hands the coach only the machine', () => {
  const page = readFileSync(new URL('../src/pages/EngineTrainingDayPage.tsx', import.meta.url), 'utf8');
  assert.ok(page.includes('const breakdown = breakdownFor();'));
  assert.ok(page.includes('{breakdown.map((block, blockArrayIdx) => {'));
  // No part's target is worked out inside the Workout Details markup.
  const details = page.slice(page.indexOf('className="engine-breakdown-toggle"'), page.indexOf('{/* Workout History'));
  assert.ok(details.includes('Workout Details') && details.includes('engine-breakdown-row'));
  assert.ok(!details.includes('goalFor('), 'Workout Details computes a target');
  // Three ways into the coach: Warm-up, AI Coach and "Pace this" (one take
  // since 2026-12-19: the server decides whether a time trial is on record).
  // Each carries the machine and unit, and no target or rows of the page's own.
  const navs = page.match(/navigate\(`\/engine\/training\/\$\{dayNumber\}\/review`[^\n]*/g) ?? [];
  assert.equal(navs.length, 3);
  for (const n of navs) {
    assert.ok(n.includes('modality, units: selectedUnit') || n.includes('...coachState'), n.slice(0, 80));
    assert.ok(!n.includes('screenTargets') && !n.includes('targetPace'), n.slice(0, 80));
  }
  const review = readFileSync(new URL('../src/pages/EngineTrainingDayReviewPage.tsx', import.meta.url), 'utf8');
  assert.ok(!review.includes('engine_screen_targets') && !review.includes('engine_target_pace'));
});

test('the day page saves nothing itself: the server scores and saves the session', () => {
  const page = readFileSync(new URL('../src/pages/EngineTrainingDayPage.tsx', import.meta.url), 'utf8');
  assert.ok(page.includes("supabase.functions.invoke('engine-session-save'"));
  for (const gone of ['computeTargetPace', 'saveWorkoutSession', 'saveTimeTrial', 'updatePerformanceMetrics', 'advanceCurrentDay', 'getPerformanceMetrics', 'isPersonalBestSession', 'rolling_avg_ratio', 'performance_ratio:', 'perfRatio', 'useState(5)']) {
    assert.ok(!page.includes(gone), gone);
  }
  const svc = readFileSync(new URL('../src/lib/engineService.ts', import.meta.url), 'utf8');
  for (const gone of ['export async function saveWorkoutSession', 'export async function saveTimeTrial', 'update_engine_performance_metrics', 'export async function advanceCurrentDay', "from('engine_user_performance_metrics')\n    .select"]) {
    assert.ok(!svc.includes(gone), gone);
  }
  // A time trial is retired per machine AND unit: a trial in calories and one in watts are two baselines.
  const fn = readFileSync(new URL('../supabase/functions/engine-session-save/index.ts', import.meta.url), 'utf8');
  assert.ok(/\.eq\("modality", modality\)\.eq\("units", units\)\.eq\("is_current", true\)/.test(fn));
});

