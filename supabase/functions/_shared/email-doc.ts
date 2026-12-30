/**
 * email-doc — the message an admin writes in the composer on a member's
 * page, as the formatted editor hands it over (2026-12-30).
 *
 * The editor shows the email as it will look: bold, italic, underline,
 * colour, links, lists and pictures are applied with buttons, not typed as
 * codes. What it sends is a small tree (paragraphs holding runs of text,
 * each run with its marks), never HTML. The server walks that tree and
 * writes the HTML itself, so nothing the browser sends is ever trusted as
 * markup: every piece of text is escaped, a link is kept only when it is
 * http, https or mailto, a colour only when it is a plain colour value, a
 * picture only when its attachment came with the request.
 *
 * Also here, because the composer and the tests need the same answer:
 *   legacyTextToHtml  the old typed-codes text (the saved drafts) as HTML
 *                     the editor can open;
 *   docToLegacyText   a document as the old typed-codes text. The composer
 *                     sends it beside the document, so a send still works
 *                     in the minutes between the app going live and the
 *                     send function being deployed.
 *
 * Pure: no Deno.env, no network, so it is tested directly and the app
 * imports it too.
 */

import { LINK_STYLE } from "./manual-email.ts";

export interface DocMark {
  type?: unknown;
  attrs?: Record<string, unknown> | null;
}
export interface DocNode {
  type?: unknown;
  text?: unknown;
  attrs?: Record<string, unknown> | null;
  marks?: unknown;
  content?: unknown;
}

/** Lines sit flush, like a mail program's compose window: a blank line is
 *  an empty paragraph the writer put there. So the email is spaced exactly
 *  as the editor showed it. */
export const PARAGRAPH_STYLE = "margin: 0;";
export const LIST_STYLE = "margin: 0; padding-left: 24px;";
export const IMG_STYLE = "max-width: 100%; height: auto; border-radius: 8px; margin: 12px 0; display: block;";
export const QUOTE_STYLE = "margin: 0; border-left: 3px solid #ff3a3a; padding-left: 14px; font-style: italic; font-weight: 600; color: #333;";

const HEADLINE_TOKEN = "{eval_headline}";
const SAFE_HREF = /^(https?:\/\/|mailto:)[^\s"<>]+$/i;
const SAFE_COLOR = /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.]+%?(\s*,\s*[\d.]+%?){2,3}\s*\))$/i;
const MAX_DEPTH = 12;

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function children(node: DocNode): DocNode[] {
  return Array.isArray(node.content) ? (node.content as DocNode[]).filter((n) => n && typeof n === "object") : [];
}

function marksOf(node: DocNode): DocMark[] {
  return Array.isArray(node.marks) ? (node.marks as DocMark[]).filter((m) => m && typeof m === "object") : [];
}

/** True when the value is a document the editor could have produced. */
export function isEmailDoc(value: unknown): value is DocNode {
  return !!value && typeof value === "object" && (value as DocNode).type === "doc" && Array.isArray((value as DocNode).content);
}

/** The words of the document, one line per paragraph. Used to tell an
 *  empty message from a written one and to find the {eval_headline} token. */
export function docPlainText(node: DocNode, depth = 0): string {
  if (depth > MAX_DEPTH) return "";
  if (node.type === "text") return typeof node.text === "string" ? node.text : "";
  if (node.type === "hardBreak") return "\n";
  const kids = children(node);
  const inline = node.type === "paragraph";
  return kids.map((k) => docPlainText(k, depth + 1)).join(inline ? "" : "\n");
}

/** The cid of every picture in the document, in order. */
export function docImageCids(node: DocNode, depth = 0): string[] {
  if (depth > MAX_DEPTH) return [];
  if (node.type === "image") {
    const cid = node.attrs?.cid;
    return typeof cid === "string" && cid ? [cid] : [];
  }
  return children(node).flatMap((k) => docImageCids(k, depth + 1));
}

export interface RenderDocOptions {
  /** The recipient's first name, for {first_name}. */
  firstName: string;
  /** The evaluation's one-line verdict for {eval_headline}; null leaves the
   *  token as typed. */
  evalHeadline?: string | null;
  /** The cids of the attachments that came with the request. A picture
   *  whose cid is not here is left out. */
  cids?: Iterable<string>;
}

function renderText(node: DocNode, opts: RenderDocOptions): string {
  const raw = typeof node.text === "string" ? node.text : "";
  if (!raw) return "";
  const marks = marksOf(node);
  const linkMark = marks.find((m) => m.type === "link");
  const href = typeof linkMark?.attrs?.href === "string" ? linkMark.attrs.href.trim() : "";
  const linked = SAFE_HREF.test(href);

  let html = esc(raw).replace(/\{first_name\}/g, () => esc(opts.firstName));
  if (typeof opts.evalHeadline === "string") {
    const quoted = `&ldquo;${esc(opts.evalHeadline)}&rdquo;`;
    html = html.replace(/\{eval_headline\}/g, () => quoted);
  }
  // A web address typed out in full is clickable even when no link was made
  // of it, as it always was.
  if (!linked) {
    html = html.replace(/(https?:\/\/[^\s<]+)/g, `<a href="$1" style="${LINK_STYLE}">$1</a>`);
  }

  const color = marks.find((m) => m.type === "textStyle")?.attrs?.color;
  if (typeof color === "string" && SAFE_COLOR.test(color.trim())) {
    html = `<span style="color: ${color.trim()};">${html}</span>`;
  }
  if (marks.some((m) => m.type === "underline")) html = `<u>${html}</u>`;
  if (marks.some((m) => m.type === "italic")) html = `<em>${html}</em>`;
  if (marks.some((m) => m.type === "bold")) html = `<strong>${html}</strong>`;
  if (linked) html = `<a href="${esc(href)}" style="${LINK_STYLE}">${html}</a>`;
  return html;
}

function renderInline(nodes: DocNode[], opts: RenderDocOptions): string {
  return nodes.map((n) => {
    if (n.type === "text") return renderText(n, opts);
    if (n.type === "hardBreak") return "<br/>";
    return "";
  }).join("");
}

function renderBlock(node: DocNode, opts: RenderDocOptions, cids: Set<string>, depth: number): string {
  if (depth > MAX_DEPTH) return "";
  const kids = children(node);
  switch (node.type) {
    case "paragraph": {
      // The headline on a line of its own is a pull-quote (the draft's
      // layout); inside a sentence it is a plain quoted run.
      if (typeof opts.evalHeadline === "string" && docPlainText(node).trim() === HEADLINE_TOKEN) {
        return `<p style="${QUOTE_STYLE}">&ldquo;${esc(opts.evalHeadline)}&rdquo;</p>`;
      }
      const inner = renderInline(kids, opts);
      return `<p style="${PARAGRAPH_STYLE}">${inner || "<br/>"}</p>`;
    }
    case "bulletList":
    case "orderedList": {
      const tag = node.type === "bulletList" ? "ul" : "ol";
      const items = kids.filter((k) => k.type === "listItem")
        .map((k) => `<li>${children(k).map((c) => renderBlock(c, opts, cids, depth + 1)).join("")}</li>`);
      return items.length ? `<${tag} style="${LIST_STYLE}">${items.join("")}</${tag}>` : "";
    }
    case "image": {
      const cid = node.attrs?.cid;
      if (typeof cid !== "string" || !cids.has(cid)) return "";
      return `<img src="cid:${esc(cid)}" alt="" style="${IMG_STYLE}" />`;
    }
    default:
      // Anything the editor does not make is written as its plain words.
      return kids.length ? kids.map((k) => renderBlock(k, opts, cids, depth + 1)).join("") : "";
  }
}

/** The document as the blocks of an email body, in order. */
export function renderEmailDoc(doc: DocNode, opts: RenderDocOptions): string[] {
  const cids = new Set(opts.cids ?? []);
  const blocks = children(doc).map((n) => renderBlock(n, opts, cids, 1)).filter((s) => s.length > 0);
  // Blank lines left at the very top or bottom are not part of the message
  // (the editor keeps an empty line after a list or a picture).
  const blank = `<p style="${PARAGRAPH_STYLE}"><br/></p>`;
  while (blocks.length && blocks[0] === blank) blocks.shift();
  while (blocks.length && blocks[blocks.length - 1] === blank) blocks.pop();
  return blocks;
}

// ── The old typed-codes text ────────────────────────────────────────────

const MARKDOWN_LINK = /\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)/g;

function emphasis(escaped: string): string {
  return escaped
    .replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*\s][^*\n]*?[^*\s]|[^*\s])\*/g, "<em>$1</em>");
}

/** The old typed-codes text (blank lines, **bold**, *italic*,
 *  [words](address)) as HTML the editor opens: one paragraph per line, an
 *  empty paragraph per blank line. This is how the saved drafts load. */
export function legacyTextToHtml(text: string): string {
  return text.replace(/\r\n?/g, "\n").split("\n").map((line) => {
    const links: string[] = [];
    const held = line.replace(MARKDOWN_LINK, (_m, words: string, url: string) => {
      links.push(`<a href="${esc(url)}">${emphasis(esc(words))}</a>`);
      return `\u00a7\u00a7L${links.length - 1}\u00a7\u00a7`;
    });
    const html = emphasis(esc(held)).replace(/\u00a7\u00a7L(\d+)\u00a7\u00a7/g, (_m, i: string) => links[Number(i)] ?? "");
    return `<p>${html}</p>`;
  }).join("");
}

function legacyInline(nodes: DocNode[]): string {
  return nodes.map((n) => {
    if (n.type === "hardBreak") return "\n";
    if (n.type !== "text" || typeof n.text !== "string") return "";
    const marks = marksOf(n);
    let s = n.text;
    // The codes must hug the words: "** bold**" is not read as bold.
    const wrap = (code: string) => {
      const m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
      if (m && m[2]) s = `${m[1]}${code}${m[2]}${code}${m[3]}`;
    };
    if (marks.some((m) => m.type === "italic")) wrap("*");
    if (marks.some((m) => m.type === "bold")) wrap("**");
    const link = marks.find((m) => m.type === "link");
    const href = typeof link?.attrs?.href === "string" ? link.attrs.href.trim() : "";
    if (SAFE_HREF.test(href) && !/[)\s]/.test(href) && s.trim()) {
      s = s.trim() === href ? href : `[${s.replace(/[[\]]/g, "")}](${href})`;
    }
    return s;
  }).join("");
}

function legacyBlock(node: DocNode, depth: number): string[] {
  if (depth > MAX_DEPTH) return [];
  const kids = children(node);
  switch (node.type) {
    case "paragraph":
      return [legacyInline(kids)];
    case "bulletList":
    case "orderedList":
      return kids.filter((k) => k.type === "listItem").map((k, i) => {
        const lead = node.type === "bulletList" ? "\u2022 " : `${i + 1}. `;
        return lead + children(k).flatMap((c) => legacyBlock(c, depth + 1)).join(" ");
      });
    case "image": {
      const n = typeof node.attrs?.cid === "string" ? node.attrs.cid.match(/^img-(\d+)-/)?.[1] : undefined;
      return n ? [`[image:${n}]`] : [];
    }
    default:
      return kids.flatMap((k) => legacyBlock(k, depth + 1));
  }
}

/** The document as the old typed-codes text. Underline and colour have no
 *  code and are dropped; everything else survives. */
export function docToLegacyText(doc: DocNode): string {
  return children(doc).flatMap((n) => legacyBlock(n, 1)).join("\n").trim();
}

/** What someone types into the address box, as a link the email can carry. */
export function normalizeHref(typed: string): string | null {
  const s = typed.trim();
  if (!s || /\s/.test(s)) return null;
  if (/^(https?:\/\/|mailto:)/i.test(s)) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null; // any other scheme (javascript:, data:, ...)
  if (/^[^@/]+@[^@/]+\.[^@/]+$/.test(s)) return `mailto:${s}`;
  return `https://${s}`;
}
