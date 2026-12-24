// Each side or total (owner, 2026-12-24): every writer is told to say which,
// in one of two fixed forms.
import { assert } from "jsr:@std/assert@1";
import { ONE_SIDED_NOTE_RULE } from "./row-rules.ts";
import { blockRulesForAChange } from "./v2-system-prompt.ts";
import { weekWriterSystemPrompt } from "./v2-system-prompt.ts";
import { metconComposerSystemPrompt } from "./metcon-composer-prompt.ts";

Deno.test("the rule gives the two forms the owner chose, and says reps is the total", () => {
  assert(ONE_SIDED_NOTE_RULE.includes('"8 each side"'));
  assert(ONE_SIDED_NOTE_RULE.includes('"alternating, 16 total"'));
  assert(ONE_SIDED_NOTE_RULE.includes("The reps field is always the TOTAL"));
  assert(ONE_SIDED_NOTE_RULE.includes("Never put either form on a two-sided movement"));
});

Deno.test("the week writer, the change writer and the metcon composer all carry the rule", () => {
  for (const [name, text] of [
    ["week writer", weekWriterSystemPrompt("lbs")],
    ["change writer", blockRulesForAChange("lbs")],
    ["metcon composer", metconComposerSystemPrompt("lbs")],
  ] as const) assert(text.includes(ONE_SIDED_NOTE_RULE), name);
});

Deno.test("the metcon composer's empty-note rule allows the each-side form", () => {
  assert(metconComposerSystemPrompt("lbs").includes("and the each-side form below."));
});
