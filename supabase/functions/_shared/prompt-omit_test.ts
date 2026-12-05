import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { omitSections } from "./prompt-omit.ts";

const TEXT = "\n\nMEMBER PROFILE (saved):\n- Age: 35\n\nTHE ATHLETE'S EVALUATION (shown):\nHeadline: x\n\nThe Achilles is the constraint.\nRope work stays out.\n\nLOGGED ACTIVITIES (30 days):\n- a ride";

Deno.test("omitSections removes a section up to the next heading, paragraphs inside it included", () => {
  const r = omitSections(TEXT, ["THE ATHLETE'S EVALUATION"]);
  assertEquals(r.text, "\n\nMEMBER PROFILE (saved):\n- Age: 35\n\nLOGGED ACTIVITIES (30 days):\n- a ride");
  assertEquals(r.omitted, ["THE ATHLETE'S EVALUATION"]);
});

Deno.test("omitSections: the last section goes to the end, and an unknown heading removes nothing", () => {
  assertEquals(omitSections(TEXT, ["LOGGED ACTIVITIES"]).text.endsWith("Rope work stays out."), true);
  const r = omitSections(TEXT, ["NO SUCH SECTION"]);
  assertEquals(r.text, TEXT); assertEquals(r.missing, ["NO SUCH SECTION"]);
});

Deno.test("only a dry run can leave a section out of what the coach is given", () => {
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  assertEquals(chat.split("omitSections(").length - 1, 1);
  assertEquals(chat.includes("dryRun && Array.isArray(body?.dry_run_omit)"), true);
});

Deno.test("only a dry run can turn the coach's thinking step on", () => {
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  assertEquals(chat.includes("const thinkingTest = dryRun && body?.dry_run_thinking === true;"), true);
  assertEquals(chat.split("claudeBody.thinking =").length - 1, 1);
});
