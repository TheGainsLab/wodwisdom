/**
 * prompt-omit.ts — leave named sections out of the text the coach is given.
 * FOR DRY RUNS ONLY (2026-12-04): when the coach states something false and
 * every line it was given is true, the way to find the source is to hide one
 * section at a time and ask again. The live chat never calls this.
 *
 * A section starts at a blank line followed by its heading in capitals
 * ("\n\nTHE ATHLETE'S EVALUATION (…") and runs to the next such heading.
 */

/** Where a section starts: a blank line, then at least 7 characters of
 *  capitals (spaces, apostrophes, commas, ampersands and dashes allowed). */
const SECTION_START = /\n\n(?:=== )?[A-Z][A-Z0-9 ,'’&\-—]{6,}/g;

/** Pure. Each heading is matched from the start of a section's heading line;
 *  one that matches nothing is reported in `missing` and removes nothing. */
export function omitSections(text: string, headings: string[]): { text: string; omitted: string[]; missing: string[] } {
  let out = text;
  const omitted: string[] = [];
  const missing: string[] = [];
  for (const h of headings) {
    const heading = h.trim();
    if (!heading) continue;
    const plain = out.indexOf("\n\n" + heading);
    // A section of the member's text is headed "=== TITLE ===".
    const start = plain >= 0 ? plain : out.indexOf("\n\n=== " + heading);
    if (start < 0) { missing.push(heading); continue; }
    SECTION_START.lastIndex = start + 2;
    const next = SECTION_START.exec(out);
    out = out.slice(0, start) + (next ? out.slice(next.index) : "");
    omitted.push(heading);
  }
  return { text: out, omitted, missing };
}
