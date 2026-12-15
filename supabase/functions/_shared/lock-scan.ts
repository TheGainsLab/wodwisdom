// lock-scan.ts — the reading half of the lock (2026-12-15).
//
// THE RULE (founder, 2026-12-15): every figure about a member is worked out
// in one place, the server, and every page, coach and writer reads it from
// there. The browser displays and collects.
//
// The lock is a set of tests (lock-*_test.ts) that count the known ways
// around that rule and fail when a count moves. A count that goes UP is a new
// way around. A count that goes DOWN is a fix, and the number written in the
// lock has to be lowered with it, so the ceiling follows the work down and
// never drifts back up.
//
// Everything here is a pure function of source text, so each rule can be
// shown to work both ways on a planted line (see the "check itself" tests).
// Nothing here runs in a deployed function.

/** One place code talks to a database table. */
export interface DbCall {
  table: string;
  /** read = select; write = insert, update, upsert, delete; other = the call is built up elsewhere. */
  kind: "read" | "write" | "other";
}

/** Every `.from("table")` in a source file, with what is done to the table.
 *  File storage (`storage.from("bucket")`) is not a table and is left out. */
export function dbCalls(source: string): DbCall[] {
  const out: DbCall[] = [];
  for (const m of source.matchAll(/\.from\(\s*["'`]([a-z_0-9]+)["'`]\s*\)/g)) {
    const at = m.index ?? 0;
    if (/storage\s*$/.test(source.slice(Math.max(0, at - 12), at))) continue;
    const rest = source.slice(at + m[0].length, at + m[0].length + 200);
    const verb = rest.match(/^\s*\.\s*(select|insert|update|upsert|delete)\s*\(/);
    out.push({ table: m[1], kind: !verb ? "other" : verb[1] === "select" ? "read" : "write" });
  }
  return out;
}

/** Every database function called by name: `.rpc("name"`. */
export function rpcCalls(source: string): string[] {
  return [...source.matchAll(/\.rpc\(\s*["'`]([a-z_0-9]+)["'`]/g)].map((m) => m[1]);
}

/** The fields the chat takes from the browser: the names pulled out of the
 *  request body where it is unpacked, and any read straight off `body`. */
export function fieldsTakenFromBody(source: string): string[] {
  const names = new Set<string>();
  for (const m of source.matchAll(/const\s*\{([^}]*)\}\s*=\s*body\s*;/g)) {
    for (const part of m[1].split(",")) {
      const name = part.split("=")[0].split(":")[0].trim();
      if (name) names.add(name);
    }
  }
  for (const m of source.matchAll(/\bbody\s*\??\.\s*([A-Za-z_][A-Za-z_0-9]*)/g)) names.add(m[1]);
  return [...names].sort();
}

/** Words that tell an AI to supply a figure it was not given. */
export const ESTIMATE_WORDS =
  /\b(estimat\w*|ballpark\w*|approximat\w*|roughly|best (?:read|guess)|guess\w*|assum\w*|infer\w*|extrapolat\w*)\b/i;

/** The lines of a source file that use one of those words, comments left out.
 *  A rule that FORBIDS estimating uses the word too and is counted the same:
 *  the count is a tripwire for a changed line, not a verdict on each one. */
export function estimateLines(source: string): string[] {
  return source.split("\n").filter((line) => {
    const t = line.trim();
    if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return false;
    return ESTIMATE_WORDS.test(t);
  });
}

/** One finding of the December 2026 read: a quoted line of code that works
 *  out, estimates or carries a member fact outside the member record. */
export interface Finding {
  file: string;
  /** The line it was on when read (main 77198d4). Only a pointer: the check goes by the text. */
  line: number;
  /** The code quoted from that line. */
  text: string;
  /** Kind of finding, 1 to 14 (see lock-findings_test.ts). */
  kind: string;
  group: string | null;
  fact: string | null;
  what: string;
  /** Set when the owner decided this one stays as it is. It is then not counted as open. */
  accepted?: string;
}

/** The findings whose quoted line is no longer in their file. `fileText`
 *  returns a file's text, or null when the file is gone. Findings that quote
 *  the same text from DIFFERENT lines of one file need that text there once
 *  for each line; two findings about the same line need it once. */
export function findingsNoLongerThere(findings: Finding[], fileText: (file: string) => string | null): Finding[] {
  const gone: Finding[] = [];
  const cited = new Map<string, number[]>();
  const lines = new Map<string, string[] | null>();
  for (const f of findings) {
    if (!lines.has(f.file)) lines.set(f.file, fileText(f.file)?.split("\n") ?? null);
    const ls = lines.get(f.file);
    const key = `${f.file}\u0000${f.text}`;
    const at = cited.get(key) ?? [];
    if (!at.includes(f.line)) at.push(f.line);
    cited.set(key, at);
    const need = at.indexOf(f.line) + 1;
    const quote = f.text.trim();
    const have = ls ? ls.filter((l) => l.includes(quote)).length : 0;
    if (have < need) gone.push(f);
  }
  return gone;
}

/** Compare today's counts with the counts written in the lock.
 *  `up` = new or higher (a new way around); `down` = lower or gone (a fix
 *  whose number has not been lowered yet). */
export function compareCounts(now: Record<string, number>, locked: Record<string, number>): { up: string[]; down: string[] } {
  const up: string[] = [];
  const down: string[] = [];
  for (const key of new Set([...Object.keys(now), ...Object.keys(locked)])) {
    const a = now[key] ?? 0;
    const b = locked[key] ?? 0;
    if (a > b) up.push(`${key}: ${b} -> ${a}`);
    if (a < b) down.push(`${key}: ${b} -> ${a}`);
  }
  return { up: up.sort(), down: down.sort() };
}

/** Add one to a count. */
export function bump(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

// ── part 7: arithmetic in a page ────────────────────────────────────────────

/** A line with its comments, quoted text and tags taken out, so that only
 *  code is left to look at. Text inside ${...} in a template is kept. */
export function codeOnly(line: string): string {
  let s = line;
  if (/^\s*(\/\/|\*|\/\*)/.test(s)) return "";
  s = s.replace(/`[^`]*`/g, (t) => "`" + (t.match(/\$\{[^}]*\}/g) ?? []).join(" ") + "`");
  s = s.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'(?:[^'\\]|\\.)*'/g, "''");
  s = s.replace(/\/\/.*$/, "").replace(/\/\*.*?\*\//g, "");
  s = s.replace(/<\/?[A-Za-z][\w.]*|\/>/g, " ");
  return s;
}

const ARITHMETIC = [
  /\bMath\.(round|floor|ceil|min|max|abs|pow|sqrt|trunc)\(/,
  /\.reduce\(/,
  /\.toFixed\(/,
  /[\w)\]]\s*[*%]\s*[\w(]/, // times, remainder
  /[\w)\]]\s*\/\s*[\w(]/, // divided by
  /[\w)\]]\s+[-+]\s+[\w(]/, // minus, plus (between two values, not joined to quoted text)
  /[-+*/]=/, // add to, take from, scale
];

/** The lines of a file that do arithmetic. A tripwire: it cannot tell a
 *  member's figure from a layout sum, so every such line is counted. */
export function arithmeticLines(source: string): string[] {
  return source.split("\n").filter((line) => {
    if (/^\s*import\b/.test(line)) return false;
    const code = codeOnly(line);
    return ARITHMETIC.some((re) => re.test(code));
  });
}
