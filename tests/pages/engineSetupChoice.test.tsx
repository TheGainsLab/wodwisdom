/**
 * Engine setup: the first screen is the choice between a track and the
 * Engine building the days (founder, 2026-12-14).
 *
 * Two new subscribers cancelled within minutes: one could not find the Hyrox
 * track, one typed a goal and met an assessment month nobody had mentioned.
 * The choice was always in the app; setup now makes it the first question.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const calls: string[] = [];
const TRACKS = [
  ['main_5day', 'Year of the Engine', 5, 720, 36],
  ['main_3day', 'Year of the Engine (3-Day)', 3, 432, 36],
  ['main_4day', 'Year of the Engine (4-Day)', 4, 576, 36],
  ['main_5day_varied', 'Mini Cycle', 5, 720, 36],
  ['main_3day_varied', 'Mini Cycle (3-Day)', 3, 432, 36],
  ['vo2max_3day', 'VO2 Max (3-Day)', 3, 144, 12],
  ['vo2max_4day', 'VO2 Max (4-Day)', 4, 192, 12],
  ['hyrox_3day', 'Hyrox Race Prep (3-Day)', 3, 144, 12],
  ['hyrox_5day', 'Hyrox Race Prep (5-Day)', 5, 240, 12],
].map(([id, name, days_per_week, total_days, total_months], i) => ({
  id, name, description: `About ${name}.`, days_per_week, total_days, total_months, sort_order: i + 1, is_active: true,
}));

// The flag is ON in the member's row here, to show a track pick does not
// depend on what it was before: choosing a track turns it off.
const BY_DAYS: Record<number, string> = { 3: 'main_3day', 4: 'main_4day', 5: 'main_5day' };
vi.mock('../../src/lib/engineService', () => ({
  // The list as the server sends it (engine-settings program_options).
  loadProgramOptions: async () => ({
    programs: TRACKS.map((t) => ({ ...t, sessions_per_month: Math.round((t.total_days as number) / (t.total_months as number)), current: false, recommended: t.sort_order === 1 })),
    cadences: [3, 4, 5].map((days) => ({ days, program_id: BY_DAYS[days], sessions_per_month: days * 4 })),
    engine_program_version: null, engine_goal: '', engine_ai_sequencing: true,
  }),
  // The program and the sequencer choice are one save.
  saveProgramVersion: async (id: string, sequencing?: boolean) => {
    if (sequencing != null) calls.push(sequencing ? 'sequencer:on' : 'sequencer:off');
    calls.push(`program:${id}`);
    return { program_id: id, day: 1, goal_error: null };
  },
  // Days a week and the goal go up together; the server picks the program.
  startEngineByDays: async (days: number, goal: string) => {
    calls.push(`days:${days}`, `goal:${goal}`);
    return { program_id: BY_DAYS[days], day: 1, goal_error: goal === 'FAIL' ? 'Your program is set. Your goal could not be saved: add it from the Engine page.' : null };
  },
  saveEngineGoal: async (g: string) => { calls.push(`goal:${g}`); },
  switchProgram: async () => { calls.push('switch'); },
  restartProgram: async () => { calls.push('restart'); },
}));


import EngineSetup from '../../src/components/engine/EngineSetup';

const TRACK_CHOICE = 'Follow a track';
const SEQUENCER_CHOICE = 'Let the Engine build my days';

async function open() {
  const onDone = vi.fn();
  render(<EngineSetup onDone={onDone} />);
  await screen.findByText('Welcome to the Year of the Engine');
  return onDone;
}

describe('Engine setup starts with the choice', () => {
  beforeEach(() => { calls.length = 0; });

  it('1. the first screen shows both ways to train, the track first, and nothing else to answer', async () => {
    await open();
    expect(screen.getByText('There are two ways to train with us.')).toBeTruthy();
    const page = document.body.textContent ?? '';
    expect(page.indexOf(TRACK_CHOICE)).toBeGreaterThan(-1);
    expect(page.indexOf(SEQUENCER_CHOICE)).toBeGreaterThan(page.indexOf(TRACK_CHOICE));
    // No days-per-week buttons, no goal box, no list of tracks yet.
    expect(document.querySelector('textarea')).toBeNull();
    expect(screen.queryByText('How many days a week?')).toBeNull();
    expect(screen.queryByText('Hyrox Race Prep (5-Day)')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('2. the Engine-builds-my-days choice says month one is an assessment, before it is chosen', async () => {
    await open();
    const card = screen.getByText(SEQUENCER_CHOICE).closest('button')!;
    expect(card.textContent).toContain('Month one is an assessment');
    expect(card.textContent).toContain('From month two');
  });

  it('3. under both choices it says you can switch at any time, both ways', async () => {
    await open();
    const page = document.body.textContent ?? '';
    const line = 'You can switch at any time: change track, or turn the Engine building your days on or off.';
    expect(page).toContain(line);
    expect(page.indexOf(line)).toBeGreaterThan(page.indexOf(SEQUENCER_CHOICE));
  });

  it('4. a track: all nine are listed, no goal is asked, and the pick starts that track with the sequencer off', async () => {
    const onDone = await open();
    fireEvent.click(screen.getByText(TRACK_CHOICE));
    await screen.findByText('Choose your track');
    for (const t of TRACKS) expect(screen.getByText(t.name as string)).toBeTruthy();
    expect(document.querySelector('textarea')).toBeNull();
    expect(screen.queryByText(/What are you working toward/)).toBeNull();

    fireEvent.click(screen.getByText('Hyrox Race Prep (5-Day)'));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('hyrox_5day', 1));
    expect(calls).toEqual(['sequencer:off', 'program:hyrox_5day']);
  });

  it('5. the Engine builds my days: days per week and the goal, then Day 1 with the sequencer on', async () => {
    const onDone = await open();
    fireEvent.click(screen.getByText(SEQUENCER_CHOICE));
    await screen.findByText('How many days a week?');
    // Only 3, 4 and 5: no track names here.
    expect(screen.queryByText('Hyrox Race Prep (5-Day)')).toBeNull();
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Faster 5k' } });
    fireEvent.click(screen.getByText('4'));
    fireEvent.click(screen.getByText('Start Day 1'));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('main_4day', 1));
    expect(calls).toEqual(['days:4', 'goal:Faster 5k']);
  });

  it('5b. a goal that could not be saved is said before moving on', async () => {
    const onDone = await open();
    fireEvent.click(screen.getByText(SEQUENCER_CHOICE));
    await screen.findByText('How many days a week?');
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'FAIL' } });
    fireEvent.click(screen.getByText('3'));
    fireEvent.click(screen.getByText('Start Day 1'));
    await screen.findByText('Your program is set. Your goal could not be saved: add it from the Engine page.');
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Continue'));
    expect(onDone).toHaveBeenCalledWith('main_3day', 1);
  });

  it('6. the assessment is said once: not again on the days-and-goal screen', async () => {
    await open();
    fireEvent.click(screen.getByText(SEQUENCER_CHOICE));
    await screen.findByText('How many days a week?');
    expect(document.body.textContent).not.toContain('Month one is');
  });

  it('7. Back returns to the choice from either side, and nothing has been saved', async () => {
    await open();
    fireEvent.click(screen.getByText(TRACK_CHOICE));
    await screen.findByText('Choose your track');
    fireEvent.click(screen.getByText('Back'));
    await screen.findByText('There are two ways to train with us.');
    fireEvent.click(screen.getByText(SEQUENCER_CHOICE));
    await screen.findByText('How many days a week?');
    fireEvent.click(screen.getByText('Back'));
    await screen.findByText('There are two ways to train with us.');
    expect(calls).toEqual([]);
  });
});
