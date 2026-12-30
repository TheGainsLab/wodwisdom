import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { docImageCids, docPlainText, docToLegacyText, isEmailDoc, legacyTextToHtml, normalizeHref, renderEmailDoc } from "./email-doc.ts";
import { LINK_STYLE } from "./manual-email.ts";

const text = (t: string, ...marks: Array<{ type: string; attrs?: Record<string, unknown> }>) => ({ type: "text", text: t, marks });
const p = (...content: unknown[]) => ({ type: "paragraph", content });
const doc = (...content: unknown[]) => ({ type: "doc", content });
const render = (d: unknown, extra: Record<string, unknown> = {}) =>
  renderEmailDoc(d as never, { firstName: "Una", ...extra }).join("");

Deno.test("a document is told from anything else", () => {
  assertEquals(isEmailDoc(doc(p(text("Hi")))), true);
  assertEquals(isEmailDoc("Hi"), false);
  assertEquals(isEmailDoc({ type: "paragraph", content: [] }), false);
  assertEquals(isEmailDoc(null), false);
});

Deno.test("lines sit flush and a blank line is kept, so the email is spaced as it was written", () => {
  assertEquals(
    render(doc(p(text("One")), p(), p(text("Two")))),
    `<p style="margin: 0;">One</p><p style="margin: 0;"><br/></p><p style="margin: 0;">Two</p>`,
  );
  // Blank lines at the very top and bottom are dropped.
  assertEquals(render(doc(p(), p(text("One")), p(), p())), `<p style="margin: 0;">One</p>`);
});

Deno.test("bold, italic, underline and colour are written out", () => {
  const html = render(doc(p(
    text("a", { type: "bold" }),
    text("b", { type: "italic" }),
    text("c", { type: "underline" }),
    text("d", { type: "textStyle", attrs: { color: "#ff3a3a" } }),
    text("e", { type: "textStyle", attrs: { color: "rgb(0, 116, 212)" } }),
  )));
  assertStringIncludes(html, "<strong>a</strong>");
  assertStringIncludes(html, "<em>b</em>");
  assertStringIncludes(html, "<u>c</u>");
  assertStringIncludes(html, `<span style="color: #ff3a3a;">d</span>`);
  assertStringIncludes(html, `<span style="color: rgb(0, 116, 212);">e</span>`);
});

Deno.test("a link is blue and underlined, and a typed-out address is clickable too", () => {
  const html = render(doc(
    p(text("Get Engine", { type: "link", attrs: { href: "https://www.thegainslab.com/checkout?plan=engine&x=1" } })),
    p(text("See https://www.thegainslab.com/examples today")),
  ));
  assertStringIncludes(html, `<a href="https://www.thegainslab.com/checkout?plan=engine&amp;x=1" style="${LINK_STYLE}">Get Engine</a>`);
  assertStringIncludes(html, `See <a href="https://www.thegainslab.com/examples" style="${LINK_STYLE}">https://www.thegainslab.com/examples</a> today`);
});

Deno.test("nothing sent by the browser is trusted as markup", () => {
  const html = render(doc(
    p(text(`<script>alert(1)</script> & "quotes"`)),
    p(text("click", { type: "link", attrs: { href: "javascript:alert(1)" } })),
    p(text("red", { type: "textStyle", attrs: { color: `red; background: url("x")` } })),
    { type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href: `https://a.b/"><img src=x>` } }] }] },
    { type: "rawHtml", attrs: { html: "<b>x</b>" } },
  ));
  assertEquals(html.includes("<script"), false);
  assertStringIncludes(html, "&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;");
  assertEquals(html.includes("javascript:"), false);
  assertStringIncludes(html, `<p style="margin: 0;">click</p>`);
  assertEquals(html.includes("background"), false);
  assertEquals(html.includes("<img"), false);
  assertEquals(html.includes("<b>"), false);
});

Deno.test("{first_name} becomes the recipient's name", () => {
  assertEquals(render(doc(p(text("Hey {first_name},")))), `<p style="margin: 0;">Hey Una,</p>`);
  assertStringIncludes(renderEmailDoc(doc(p(text("Hey {first_name}"))) as never, { firstName: "<Al>" }).join(""), "Hey &lt;Al&gt;");
});

Deno.test("{eval_headline} alone on a line is a pull-quote, inside a sentence a quoted run, and stays as typed with no evaluation", () => {
  const alone = render(doc(p(text("{eval_headline}"))), { evalHeadline: "Strong engine, $5 press" });
  assertStringIncludes(alone, "border-left: 3px solid #ff3a3a");
  assertStringIncludes(alone, "&ldquo;Strong engine, $5 press&rdquo;");
  const inside = render(doc(p(text("It said {eval_headline} about you"))), { evalHeadline: "Strong engine" });
  assertEquals(inside, `<p style="margin: 0;">It said &ldquo;Strong engine&rdquo; about you</p>`);
  assertStringIncludes(render(doc(p(text("{eval_headline}")))), "{eval_headline}");
});

Deno.test("lists are written as lists", () => {
  const li = (t: string) => ({ type: "listItem", content: [p(text(t))] });
  assertEquals(
    render(doc({ type: "bulletList", content: [li("one"), li("two")] })),
    `<ul style="margin: 0; padding-left: 24px;"><li><p style="margin: 0;">one</p></li><li><p style="margin: 0;">two</p></li></ul>`,
  );
  assertStringIncludes(render(doc({ type: "orderedList", content: [li("one")] })), "<ol ");
});

Deno.test("a picture goes in only when its attachment came with the request", () => {
  const d = doc(p(text("Look")), { type: "image", attrs: { cid: "img-1-abc" } }, { type: "image", attrs: { cid: "img-2-gone" } });
  const html = render(d, { cids: ["img-1-abc"] });
  assertStringIncludes(html, `<img src="cid:img-1-abc"`);
  assertEquals(html.includes("img-2-gone"), false);
  assertEquals(docImageCids(d as never), ["img-1-abc", "img-2-gone"]);
});

Deno.test("the words of a document, for telling an empty message from a written one", () => {
  assertEquals(docPlainText(doc(p(), p()) as never).trim(), "");
  assertEquals(docPlainText(doc(p(text("Hey "), text("you", { type: "bold" })), p(text("{eval_headline}"))) as never), "Hey you\n{eval_headline}");
});

Deno.test("a saved draft in the old typed codes opens as formatted text", () => {
  assertEquals(
    legacyTextToHtml("Hey {first_name},\n\nGet **All Access** or [*Engine* →](https://x.y/checkout?plan=engine&a=1)\n<INSERT: note>"),
    `<p>Hey {first_name},</p><p></p>` +
      `<p>Get <strong>All Access</strong> or <a href="https://x.y/checkout?plan=engine&amp;a=1"><em>Engine</em> →</a></p>` +
      `<p>&lt;INSERT: note&gt;</p>`,
  );
});

Deno.test("a document as the old typed codes, for a send function that has not been updated yet", () => {
  const d = doc(
    p(text("Hey {first_name},")),
    p(),
    p(text("Get "), text("All Access ", { type: "bold" }), text("or "), text("Engine", { type: "link", attrs: { href: "https://x.y/e" } }, { type: "italic" })),
    p(text("https://x.y/plain", { type: "link", attrs: { href: "https://x.y/plain" } })),
    { type: "bulletList", content: [{ type: "listItem", content: [p(text("one"))] }] },
    { type: "image", attrs: { cid: "img-2-abc" } },
    p(text("under", { type: "underline" }, { type: "textStyle", attrs: { color: "#f00" } })),
  );
  assertEquals(
    docToLegacyText(d as never),
    "Hey {first_name},\n\nGet **All Access** or [*Engine*](https://x.y/e)\nhttps://x.y/plain\n\u2022 one\n[image:2]\nunder",
  );
});

Deno.test("what is typed in the Link box becomes a real address, or is refused", () => {
  assertEquals(normalizeHref("thegainslab.com/pricing"), "https://thegainslab.com/pricing");
  assertEquals(normalizeHref(" https://www.thegainslab.com/examples "), "https://www.thegainslab.com/examples");
  assertEquals(normalizeHref("matt@thegainslab.com"), "mailto:matt@thegainslab.com");
  assertEquals(normalizeHref("mailto:matt@thegainslab.com"), "mailto:matt@thegainslab.com");
  assertEquals(normalizeHref("javascript:alert(1)"), null);
  assertEquals(normalizeHref("two words"), null);
  assertEquals(normalizeHref("   "), null);
});
