// The Engine day's "Workout Details" rows are built by the server
// (supabase/functions/_shared/engine-day-rows.ts, tested there) and drawn by
// the day page. The browser keeps only the shape of a row and the lookup the
// live timer uses, tested here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { workRowAt, type BreakdownBlock, type BreakdownRow } from '../src/lib/engineBreakdown.ts';

const work = (label: string, goal: number | null): BreakdownRow => ({ key: label, kind: 'work', label, durationSeconds: 60, goal, text: null, goal_text: goal == null ? null : `~${goal} cal`, goal_main: null, goal_sub: null });
const rest: BreakdownRow = { key: 'rest', kind: 'rest', label: 'REST', durationSeconds: 60, goal: null, text: null, goal_text: null, goal_main: null, goal_sub: null };

test('the live timer shows the goal of the same row Workout Details showed', () => {
  const rows: BreakdownBlock[] = [
    { blockIdx: 0, pace: '70–90%', rows: [work('R1', 28), rest, work('R2', 32), rest, work('R3', 36)] },
    { blockIdx: 2, pace: '70%', rows: [work('WORK', 70), work('FLUX', 16), work('WORK', 70), work('FLUX', 18)] },
  ];
  // The n-th work part of a block is the n-th work row: rest rows are not counted.
  assert.deepEqual([0, 1, 2].map((n) => workRowAt(rows, 0, n)?.goal), [28, 32, 36]);
  assert.deepEqual([0, 1, 2, 3].map((n) => workRowAt(rows, 2, n)?.label), ['WORK', 'FLUX', 'WORK', 'FLUX']);
  assert.deepEqual([1, 3].map((n) => workRowAt(rows, 2, n)?.goal), [16, 18]);
  assert.equal(workRowAt(rows, 2, 4), null);
  assert.equal(workRowAt(rows, 1, 0), null);
  const page = readFileSync(new URL('../src/pages/EngineTrainingDayPage.tsx', import.meta.url), 'utf8');
  assert.ok(page.includes('const row = workRowAt(breakdownFor(), seg.blockIndex, nthWork);'));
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
  // Four ways into the coach: Warm-up, AI Coach, and the two "Pace this" takes.
  // Each carries the machine and unit, and no target or rows of the page's own.
  const navs = page.match(/navigate\(`\/engine\/training\/\$\{dayNumber\}\/review`[^\n]*/g) ?? [];
  assert.equal(navs.length, 4);
  assert.ok(page.includes('const coachState = { modality, units: selectedUnit };'));
  for (const n of navs) {
    assert.ok(n.includes('modality, units: selectedUnit') || n.includes('...coachState'), n.slice(0, 80));
    assert.ok(!n.includes('screenTargets') && !n.includes('targetPace'), n.slice(0, 80));
  }
  const review = readFileSync(new URL('../src/pages/EngineTrainingDayReviewPage.tsx', import.meta.url), 'utf8');
  assert.ok(!review.includes('engine_screen_targets') && !review.includes('engine_target_pace'));
});

test('a time trial is saved per machine AND unit', () => {
  const svc = readFileSync(new URL('../src/lib/engineService.ts', import.meta.url), 'utf8');
  const save = svc.slice(svc.indexOf('export async function saveTimeTrial'), svc.indexOf('// ─── Modality preferences'));
  assert.ok(/\.eq\('modality', trial\.modality\)\s*\.eq\('units', trial\.units\)\s*\.eq\('is_current', true\)/.test(save));
});

