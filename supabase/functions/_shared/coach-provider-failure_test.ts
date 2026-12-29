import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { askWithOneRetry, failureProps, worthRetrying } from "./coach-provider-failure.ts";

const reply = (status: number, body = "{}") => new Response(body, { status });
const noWait = () => Promise.resolve();

Deno.test("a second try is made for the provider's own trouble, not for a wrong request", () => {
  for (const s of [429, 500, 502, 503, 504, 529]) assert(worthRetrying(s), String(s));
  for (const s of [400, 401, 403, 404, 413]) assert(!worthRetrying(s), String(s));
});

Deno.test("an answered request is sent once and records nothing", async () => {
  let sent = 0;
  const r = await askWithOneRetry(() => { sent++; return Promise.resolve(reply(200)); }, noWait);
  assertEquals([sent, r.resp.status, r.failures.length], [1, 200, 0]);
});

Deno.test("an overloaded provider is tried once more; the first rejection is still recorded", async () => {
  const replies = [reply(529, '{"error":{"type":"overloaded_error","message":"Overloaded"}}'), reply(200)];
  let sent = 0;
  const r = await askWithOneRetry(() => Promise.resolve(replies[sent++]), noWait);
  assertEquals([sent, r.resp.ok, r.failures.length, r.failures[0].status], [2, true, 1, 529]);
});

Deno.test("two rejections in a row: sent twice, never a third time, both recorded", async () => {
  let sent = 0;
  const r = await askWithOneRetry(() => { sent++; return Promise.resolve(reply(500, "down")); }, noWait);
  assertEquals([sent, r.resp.ok, r.failures.length], [2, false, 2]);
});

Deno.test("a request the provider calls wrong is not sent again", async () => {
  let sent = 0;
  const r = await askWithOneRetry(() => { sent++; return Promise.resolve(reply(400, "bad")); }, noWait);
  assertEquals([sent, r.failures.length], [1, 1]);
});

Deno.test("what is recorded: the provider's status, kind and reason, cut to 300 characters", () => {
  const long = "x".repeat(500);
  const p = failureProps(
    { status: 400, text: JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: long } }) },
    { where: "first_call", attempt: 1, answered_after_retry: false },
  );
  assertEquals([p.status, p.type, (p.message as string).length, p.where, p.attempt, p.answered_after_retry], [400, "invalid_request_error", 300, "first_call", 1, false]);
  const plain = failureProps({ status: 502, text: "Bad gateway" }, { where: "follow_up", attempt: 1, answered_after_retry: false });
  assertEquals([plain.type, plain.message], [null, "Bad gateway"]);
});
