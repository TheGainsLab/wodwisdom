// What members ask the coach, by theme. The codes are stored on
// chat_question_insights.theme (20261223300000_coach_chat_themes.sql) and
// assigned by functions/classify-chat-questions; this file only names them.
// The list came from a read of every typed coach question, April to December 2026.

export const THEME_GROUPS: Array<{ label: string; themes: Array<{ code: string; label: string }> }> = [
  { label: "Doing today's session", themes: [
    { code: 'D1', label: 'Pace and targets' },
    { code: 'D2', label: 'Targets in my units' },
    { code: 'D3', label: 'What the workout means' },
    { code: 'D4', label: "Why this session; what's coming" },
    { code: 'D5', label: 'Warm-up' },
  ] },
  { label: 'Changing the program', themes: [
    { code: 'C1', label: 'Swap: equipment' },
    { code: 'C2', label: 'Swap: pain or injury' },
    { code: 'C3', label: 'Swap or add: preference' },
    { code: 'C4', label: "Doesn't fit me" },
    { code: 'C5', label: "Doesn't match my goal" },
    { code: 'C6', label: 'One-off workout' },
  ] },
  { label: 'After the session', themes: [
    { code: 'A1', label: 'Review what I did' },
    { code: 'A2', label: 'How do I compare' },
  ] },
  { label: 'Body', themes: [
    { code: 'B1', label: 'Pain, injury, medical' },
    { code: 'B2', label: 'Fatigue, recovery, food' },
  ] },
  { label: 'Fitting it into life', themes: [
    { code: 'L1', label: 'Combining with other training' },
    { code: 'L2', label: 'Which program or track' },
  ] },
  { label: 'The app', themes: [
    { code: 'P1', label: 'Where is it; how do I' },
    { code: 'P2', label: 'Something is wrong or locked' },
  ] },
  { label: 'The coach itself', themes: [
    { code: 'K1', label: 'What can you see or remember' },
    { code: 'K2', label: "You're wrong" },
  ] },
  { label: 'General knowledge', themes: [
    { code: 'G1', label: 'Concepts and technique' },
    { code: 'G2', label: 'For my gym or athletes' },
  ] },
  { label: 'Other', themes: [
    { code: 'O1', label: 'Telling the coach about me' },
    { code: 'O2', label: 'Thanks and small talk' },
    { code: 'O3', label: 'Unclear' },
  ] },
];

export const THEME_CODES: string[] = THEME_GROUPS.flatMap((g) => g.themes.map((t) => t.code));

const NAMES: Record<string, string> = Object.fromEntries(THEME_GROUPS.flatMap((g) => g.themes.map((t) => [t.code, t.label])));

/** The name an admin sees for a theme code; the code itself if it is not known. */
export function themeLabel(code: string | null | undefined): string {
  if (!code) return '';
  return NAMES[code] ?? code;
}
