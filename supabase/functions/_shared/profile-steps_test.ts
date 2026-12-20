/**
 * Which profile steps are done has one working, on the server (stage 5b).
 * Run: deno test --no-check --allow-read --allow-env
 */
import { assert, assertEquals } from "jsr:@std/assert";
import { getTierStatus } from "./tier-status.ts";

const root = new URL("../../../", import.meta.url);
const read = (p: string): string | null => { try { return Deno.readTextFileSync(new URL(p, root)); } catch { return null; } };

function browserFiles(dir = "src/"): string[] {
  const out: string[] = [];
  for (const e of Deno.readDirSync(new URL(dir, root))) {
    if (e.isDirectory) out.push(...browserFiles(`${dir}${e.name}/`));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(`${dir}${e.name}`);
  }
  return out;
}

Deno.test("the browser has no copy of the rule: no file of its own, and no page runs it", () => {
  assertEquals(read("src/utils/tier-status.ts"), null);
  const users = browserFiles().filter((f) => /getTierStatus|tier-status['"]/.test(read(f)!));
  assertEquals(users, []);
});

Deno.test("the four screens that show a step take it from the server's answer", () => {
  for (const f of ["src/pages/HomePage.tsx", "src/pages/ProgramsListPage.tsx", "src/components/ProfileBanner.tsx"]) {
    // Since build 20 they read the whole profile answer, which carries the steps.
    assert(read(f)!.includes("fetchProfilePage("), f);
    assert(!read(f)!.includes('from("profile_evaluations")') && !read(f)!.includes("from('profile_evaluations')"), f);
  }
  // The profile page reads the steps with the rest of its answer (build 19).
  assert(read("src/pages/AthletePage.tsx")!.includes("fetchProfilePage("));
  // Home's own "step 1 is done" (age, bodyweight and gender, without height or units) is gone.
  assert(!read("src/pages/HomePage.tsx")!.includes("d.age != null"));
});

Deno.test("the answer is given by account-status and by the reply to a profile save, both from the one rule", () => {
  const fn = read("supabase/functions/account-status/index.ts")!;
  assert(fn.includes("getTierStatus(await pullProfileRow(supa, user.id))"));
  assert(fn.includes('want === "profile_steps"'));
  assert(read("supabase/functions/_shared/profile-save.ts")!.includes("steps: getTierStatus(after)"));
});

Deno.test("a member with no profile row has done no step; step 1 needs all five basics", () => {
  const none = getTierStatus(null);
  assertEquals([none.tier1.complete, none.tier2.complete, none.tier3.complete, none.canRunEval, none.canRunPrograms], [false, false, false, false, false]);
  const noHeight = getTierStatus({ age: 30, bodyweight: 180, gender: "male", units: "lbs" });
  assertEquals([noHeight.tier1.complete, noHeight.tier1.missing], [false, ["height"]]);
});

Deno.test("build 19: the profile page's credits, gates and notes are the server's; the browser has no copy", () => {
  const gone = /eval_credits_remaining|freshEvaluationNote|generateReminder|evaluationStillRunning|describeGaps|equipmentChangeLines|injuryBoxText/;
  assertEquals(browserFiles().filter((f) => gone.test(read(f)!)), []);
  const fn = read("supabase/functions/account-status/index.ts")!;
  assert(fn.includes('want === "profile_page"') && fn.includes("profilePageAnswer(await pullProfilePageRows(supa, user.id))"));
  assert(read("supabase/functions/profile-save/index.ts")!.includes("profilePageAnswer(await pullProfilePageRows(supa, user.id))"));
  assert(read("supabase/functions/chat/index.ts")!.includes("shown: profileCardShown(profileCurrent, pProposal)"));
});
