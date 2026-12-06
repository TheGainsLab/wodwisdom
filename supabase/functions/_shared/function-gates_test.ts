// deno test supabase/functions/_shared/function-gates_test.ts --no-check --allow-read
//
// The platform's token check (verify_jwt) may be turned off in config.toml
// only for a function that refuses an unknown caller in its own code
// (2026-12-02). Found the hard way: label-movements had the platform check on
// and was called by the hourly job with the stored service key, which the
// platform refuses; and four functions trust a role written inside the
// token, which proves nothing once the platform stops verifying that token.
import { assert, assertEquals } from "jsr:@std/assert";

const root = new URL("../../", import.meta.url);
const config = Deno.readTextFileSync(new URL("config.toml", root));
const source = (fn: string) => Deno.readTextFileSync(new URL(`functions/${fn}/index.ts`, root));

/** Functions whose platform check is off. */
function checkOff(): string[] {
  const out: string[] = [];
  const re = /\[functions\.([a-z0-9-]+)\]\n((?:#[^\n]*\n)*)verify_jwt\s*=\s*false/g;
  for (const m of config.matchAll(re)) out.push(m[1]);
  return out;
}

const TRUSTS_TOKEN_ROLE = /payload\?\.role === "service_role"/;

Deno.test("no function with the platform check off trusts a role written inside the token", () => {
  const off = checkOff();
  assert(off.length > 70, `expected the config's functions, found ${off.length}`);
  for (const fn of off) {
    let src: string;
    try { src = source(fn); } catch { continue; } // an entry for a function no longer in the repo
    assert(!TRUSTS_TOKEN_ROLE.test(src), `${fn}: the platform check is off, but it trusts the role inside the token`);
  }
});

Deno.test("the functions turned off on 2026-12-02 each check their caller themselves", () => {
  const off = new Set(checkOff());
  const byUser = ["admin-generate-next-month", "admin-rebuild-month", "apply-profile-update", "engine-resequence", "log-throwback", "parse-activity", "sync-resend-audiences"];
  for (const fn of byUser) {
    assert(off.has(fn), `${fn} is not turned off in config.toml`);
    const src = source(fn);
    const handler = src.slice(src.search(/Deno\.serve\(/));
    const check = handler.search(/auth\.getUser\(/);
    assert(check > 0, `${fn}: no signed-in-user check`);
    // Nothing is read from the request body, and no table is touched, before that check.
    const before = handler.slice(0, check);
    assert(!/req\.json\(\)/.test(before) && !/\.from\("/.test(before), `${fn}: does work before it checks the caller`);
    assert(/(authErr|userErr)[^\n]*\n?[^\n]*(401|Unauthorized|UNAUTHORIZED|Invalid token)/.test(handler.slice(check, check + 400)), `${fn}: an unknown caller is not refused`);
  }
  for (const fn of ["label-movements", "signature-draft-worker"]) assert(off.has(fn), `${fn} is not turned off in config.toml`);
  // The stored service key, exactly, and nothing else.
  const label = source("label-movements");
  assert(label.includes('return token !== "" && token === SUPABASE_SERVICE_KEY;'));
  assert(label.includes('if (!isServiceRole(req.headers.get("Authorization"))) return json({ error: "service role only" }, 401);'));
  const worker = source("signature-draft-worker");
  assert(/if \(bearer !== SERVICE_KEY\) \{\s*return json\(\{ error: "UNAUTHORIZED" \}, 401\);/.test(worker));
});

Deno.test("the functions that are only safe behind the platform check keep it", () => {
  const off = new Set(checkOff());
  // No check of their own; a role inside the token; a reply before the check.
  for (const fn of ["metcon-dry-run", "clean-mainsite-examples", "engine-assessment", "score-program"]) {
    assertEquals(off.has(fn), false, `${fn} must keep the platform check`);
  }
  for (const fn of ["metcon-dry-run", "clean-mainsite-examples", "engine-assessment"]) assert(TRUSTS_TOKEN_ROLE.test(source(fn)), `${fn} no longer trusts the token's role: it may be turned off now`);
});

Deno.test("the hourly job calls the tagger with the stored service key", () => {
  const cron = source("weekly-programming-cron");
  const fill = cron.slice(cron.indexOf("async function fillEmptyMovementTags("));
  assert(fill.includes("/functions/v1/label-movements") && fill.includes('"Authorization": `Bearer ${SUPABASE_SERVICE_KEY}`'));
});

// 2026-12-06: these three were open to any caller by design, and the two
// reconcilers' replies carry the email addresses of flagged members.
Deno.test("the reconcilers and the question labeller answer only the scheduler", () => {
  for (const fn of ["reconcile-engine-months", "reconcile-programming-months", "classify-chat-questions"]) {
    const src = source(fn);
    const serve = src.indexOf("Deno.serve(");
    const gate = src.indexOf("requireCronKey(req, RECONCILE_CRON_KEY)", serve);
    assert(serve > 0 && gate > serve, `${fn} must check the scheduler's key`);
    // The check comes before any database client or body read does work.
    assert(gate - serve < 600, `${fn} must check the key first`);
    assert(/if \(denied\) return denied;/.test(src.slice(gate, gate + 120)), `${fn} must refuse when denied`);
  }
});
