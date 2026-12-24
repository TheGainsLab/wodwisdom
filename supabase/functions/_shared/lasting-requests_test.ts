// Lasting requests the coach did not keep (owner, 2026-12-24): the nightly
// job marks them; the admin read lists the ones with nothing saved.
import { assert } from "jsr:@std/assert@1";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

Deno.test("the nightly job asks for the mark, reads it and saves it on new and older rows", () => {
  const job = read("../classify-chat-questions/index.ts");
  assert(job.includes("lasting — true if the member asks for something about their training to hold FROM NOW ON"));
  assert(job.includes('"not_english": false, "lasting": false}'), "the example output carries the key");
  assert(job.includes("lasting_request: item?.lasting === true"), "anything but true is false");
  assert(job.includes("not_english: l.not_english, lasting_request: l.lasting_request"), "older rows get it with their theme");
});

Deno.test("kept is worked out from what was saved near the message: a request, an applied profile change, or hidden kinds", () => {
  const sql = read("../../migrations/20261224300000_lasting_requests_not_kept.sql");
  for (const table of ["coach_notes", "profile_update_proposals", "member_hidden_block_types"]) assert(sql.includes(`FROM ${table} `), table);
  assert(sql.includes("u.outcome = 'applied'"), "a declined profile card is not kept");
  assert(sql.includes("p_mark = 'not_kept' AND i.lasting_request AND NOT coach_chat_is_tap(m.question)"));
  assert(sql.includes("AND NOT coach_chat_request_kept(m.user_id, m.created_at)"));
  assert(sql.includes("IF NOT is_current_user_admin()"), "admins only");
  assert(sql.includes("REVOKE ALL ON FUNCTION public.coach_chat_request_kept(uuid, timestamptz) FROM anon, authenticated"), "the helper is not callable by members");
});

Deno.test("the admin read keeps everything it returned before", () => {
  const before = read("../../migrations/20261223300000_coach_chat_themes.sql");
  const after = read("../../migrations/20261224300000_lasting_requests_not_kept.sql");
  for (const key of ["'total'", "'members'", "'has_more'", "'questions'", "'theme'", "'dispute'", "'pain'", "'not_english'", "'tap'", "'screen'"]) {
    assert(before.includes(key) && after.includes(key), key);
  }
  assert(after.includes("p_taps boolean DEFAULT false"), "same arguments, so the page's call still fits");
});
