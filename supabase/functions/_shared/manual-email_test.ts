import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { groupFooterHtml, isGroupSend, LINK_STYLE, listUnsubscribeHeaders, manualSendDecision } from "./manual-email.ts";

Deno.test("a template is always a group email; a custom message only when the composer says so", () => {
  assertEquals(isGroupSend("welcome_back", undefined), true);
  assertEquals(isGroupSend("welcome_back", false), true);
  assertEquals(isGroupSend("custom", true), true);
  assertEquals(isGroupSend("custom", false), false);
  assertEquals(isGroupSend("custom", undefined), false);
  assertEquals(isGroupSend("custom", "true"), false);
});

Deno.test("nobody who is still subscribed is held back", () => {
  assertEquals(manualSendDecision({ optedOut: false, group: true, confirmedOptedOut: false }), "send");
  assertEquals(manualSendDecision({ optedOut: false, group: false, confirmedOptedOut: false }), "send");
});

Deno.test("a group email never goes to someone who unsubscribed, confirmed or not", () => {
  assertEquals(manualSendDecision({ optedOut: true, group: true, confirmedOptedOut: false }), "skip_opted_out");
  assertEquals(manualSendDecision({ optedOut: true, group: true, confirmedOptedOut: true }), "skip_opted_out");
});

Deno.test("a personal note to someone who unsubscribed waits for the admin to confirm", () => {
  assertEquals(manualSendDecision({ optedOut: true, group: false, confirmedOptedOut: false }), "confirm_opted_out");
  assertEquals(manualSendDecision({ optedOut: true, group: false, confirmedOptedOut: true }), "send");
});

Deno.test("the group footer carries the unsubscribe link and the postal address, escaped", () => {
  const html = groupFooterHtml("https://x.supabase.co/functions/v1/email-unsubscribe?u=abc&t=def", "1 Main St <Suite 2>");
  assertStringIncludes(html, 'href="https://x.supabase.co/functions/v1/email-unsubscribe?u=abc&amp;t=def"');
  assertStringIncludes(html, ">Unsubscribe</a>");
  assertStringIncludes(html, "1 Main St &lt;Suite 2&gt;");
});

Deno.test("the mail client's own unsubscribe button gets the same link", () => {
  const h = listUnsubscribeHeaders("https://x/u?u=1&t=2");
  assertEquals(h["List-Unsubscribe"], "<https://x/u?u=1&t=2>");
  assertEquals(h["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
});

Deno.test("a link in a hand-sent email is blue and underlined, and sets no weight", () => {
  assertStringIncludes(LINK_STYLE, "color: #0074d4");
  assertStringIncludes(LINK_STYLE, "text-decoration: underline");
  assertEquals(LINK_STYLE.includes("font-weight"), false);
});
