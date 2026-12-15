// lock-files.ts — which files the lock reads (2026-12-15). Used by the
// lock-*_test.ts files only; nothing here runs in a deployed function.
import { arithmeticLines, bump, dbCalls, estimateLines, rpcCalls } from "./lock-scan.ts";

const ROOT = new URL("../../../", import.meta.url);

/** A file's text by its path from the top of the repository, or null when it is not there. */
export function repoFile(path: string): string | null {
  try {
    return Deno.readTextFileSync(new URL(path, ROOT));
  } catch {
    return null;
  }
}

/** Every .ts and .tsx file under a folder, as paths from the top of the repository, in order. */
export function sourceFiles(folder: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of Deno.readDirSync(new URL(dir, ROOT))) {
      const path = `${dir}${e.name}`;
      if (e.isDirectory) walk(`${path}/`);
      else if (/\.tsx?$/.test(e.name)) out.push(path);
    }
  };
  walk(folder.endsWith("/") ? folder : `${folder}/`);
  return out.sort();
}

const isTest = (p: string) => /(_test|\.test)\.tsx?$/.test(p) || p.includes("/__tests__/") || p.includes("/test/");

/** Left out of the lock, each for a reason the owner gave:
 *  - admin screens and functions are staff tools, not a member's coach;
 *  - nutrition is set aside ("ignore the nutrition");
 *  - the gym (wholesale) side holds no member facts (decided 2026-12-15);
 *  - the lock's own files, and tests. */
const OUT_OF_SCOPE = [
  /^src\/pages\/Admin/, /^src\/components\/admin\//, /^src\/lib\/admin/,
  /^src\/pages\/Nutrition/, /^src\/components\/nutrition\//, /^src\/lib\/nutrition/,
  /^supabase\/functions\/admin-/, /^supabase\/functions\/nutrition-/, /^supabase\/functions\/food-log\//,
  /^supabase\/functions\/gym-/, /^supabase\/functions\/_shared\/gym-/,
  /^supabase\/functions\/_shared\/lock-/,
];

export const inScope = (p: string) => !isTest(p) && !OUT_OF_SCOPE.some((re) => re.test(p));

/** The app's pages and their code (the browser). */
export const browserFiles = () => sourceFiles("src").filter(inScope);

/** The server's functions and what they share. */
export const serverFiles = () => sourceFiles("supabase/functions").filter(inScope);

/** The one file that reads a member's rows on the server's behalf. */
export const MEMBER_RECORD = "supabase/functions/_shared/member-record.ts";

/** Browser: every place a page reads or writes a database table itself, and
 *  every database function it calls. Key: "file table kind". */
export function browserDatabaseCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of browserFiles()) {
    const text = repoFile(file) ?? "";
    for (const c of dbCalls(text)) bump(counts, `${file} ${c.table} ${c.kind}`);
    for (const name of rpcCalls(text)) bump(counts, `${file} rpc:${name} call`);
  }
  return counts;
}

/** Server: every place a function reads a table itself rather than through
 *  the member record. Writes are the server's job and are not counted. */
export function serverReadCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of serverFiles()) {
    if (file === MEMBER_RECORD) continue;
    const text = repoFile(file) ?? "";
    for (const c of dbCalls(text)) if (c.kind !== "write") bump(counts, `${file} ${c.table} ${c.kind}`);
    for (const name of rpcCalls(text)) bump(counts, `${file} rpc:${name} call`);
  }
  return counts;
}

/** Server: how many lines of each file use a word that asks for an estimate. */
export function estimateWordCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of serverFiles()) {
    const n = estimateLines(repoFile(file) ?? "").length;
    if (n > 0) counts[file] = n;
  }
  return counts;
}

/** Browser: how many lines of each file do arithmetic. */
export function browserArithmeticCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of browserFiles()) {
    const n = arithmeticLines(repoFile(file) ?? "").length;
    if (n > 0) counts[file] = n;
  }
  return counts;
}
