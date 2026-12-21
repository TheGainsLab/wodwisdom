/**
 * Power on the competition screens: the shape of the server's answer
 * (competition-power) and the shared read of it. The provider is
 * components/competitionHistory/CompetitionPower.tsx.
 */

import { createContext, useContext } from 'react';

export interface PowerFigure {
  watts: number;
  w_per_kg: number | null;
  /** The two figures as the server wrote them for the share card. */
  watts_text: string;
  w_per_kg_text: string | null;
  basis: 'your_bodyweight' | 'standard_body_mass' | 'as_logged';
  basis_words: string;
}
export interface ResultRead {
  power: PowerFigure | null;
  top1_age_division_w_per_kg: number | null;
  at_or_above_top1: boolean;
  athletes_beaten: number | null;
  share_top_percent: number | null;
}
export interface PowerRow {
  key: string;
  competition_workout_id: string;
  year: number;
  stage: string;
  workout_name: string;
  logged: boolean;
  time_length: string | null;
}
export interface PowerView {
  workouts: number;
  average_w_per_kg: number | null;
  /** The highest W/kg among them, from the server; null with no workouts. */
  peak_w_per_kg: number | null;
  ranked: string[];
  oldest_first: string[];
}
export interface PowerAnswer {
  total_workouts: number;
  with_power: number;
  bodyweight_on_file: boolean;
  rows: Record<string, PowerRow>;
  results: Record<string, ResultRead>;
  views: Record<'any' | 'short' | 'medium' | 'long', PowerView>;
}

export type PowerState =
  | { status: 'loading' }
  | { status: 'failed'; error: string }
  | { status: 'ready'; answer: PowerAnswer };

export const POWER_UNREAD = 'Your power figures could not be loaded just now. Try again.';

export const CompetitionPowerContext = createContext<{ state: PowerState; refresh: () => void }>({
  state: { status: 'failed', error: POWER_UNREAD },
  refresh: () => {},
});

export function useCompetitionPower() {
  return useContext(CompetitionPowerContext);
}

/** The key the server files a result under. */
export function resultKey(entry: { competition_workout_id: string; source?: 'competed' | 'logged' }): string {
  return `${entry.source === 'logged' ? 'logged' : 'competed'}:${entry.competition_workout_id}`;
}
