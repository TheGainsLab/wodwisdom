import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { LINK_STYLE, manualSendDecision } from "./manual-email.ts";

Deno.test("nobody who is still subscribed is held back", () => {
  assertEquals(manualSendDecision({ optedOut: false, confirmedOptedOut: false }), "send");
});

Deno.test("an email to someone who unsubscribed waits for the admin to confirm", () => {
  assertEquals(manualSendDecision({ optedOut: true, confirmedOptedOut: false }), "confirm_opted_out");
  assertEquals(manualSendDecision({ optedOut: true, confirmedOptedOut: true }), "send");
});

Deno.test("a link in a hand-sent email is blue and underlined, and sets no weight", () => {
  assertStringIncludes(LINK_STYLE, "color: #0074d4");
  assertStringIncludes(LINK_STYLE, "text-decoration: underline");
  assertEquals(LINK_STYLE.includes("font-weight"), false);
});

// Nothing is added under what the admin wrote (founder call, 2026-12-30).
// Read from the source so a footer cannot come back unnoticed.
Deno.test("the hand-sent email function adds no footer: no unsubscribe line, no postal address, no disclosure line", async () => {
  const src = await Deno.readTextFile(new URL("../admin-send-email/index.ts", import.meta.url));
  for (const banned of ["unsubscribeUrl", "POSTAL_ADDRESS", "List-Unsubscribe", "Unsubscribe</a>", "You're getting this because"]) {
    assertEquals(src.includes(banned), false, `admin-send-email mentions ${banned}`);
  }
});
