// iA Writer HTML -> Markdown that Astro renders like the rest of the site
// (fenced code for Shiki, GFM footnotes/tables/task lists).
//
// What iA Writer sends that needs special handling:
//   footnote refs   <sup><a href="#fn1" id="fnr1" class="footnote">1</a></sup>
//   footnote list   <div class="footnotes"><hr /><ol><li id="fn1"><p>… <a class="reversefootnote">↩︎</a></p></li></ol></div>
//   table align     <th style="text-align: left">
//   task lists      <li class="task-list-item"><input type="checkbox"> <p>…</p></li>
// Elements Markdown can't express (mark, sub, sup, u, …) are kept as inline HTML instead of being dropped.

import type { Element, ElementContent, Root as HastRoot, RootContent as HastNode } from "hast";
import { fromHtml } from "hast-util-from-html";
import { defaultHandlers, type Handle, type State, toMdast } from "hast-util-to-mdast";
import type { FootnoteDefinition, Nodes as MdastNode, PhrasingContent, Root as MdastRoot } from "mdast";
import { gfmToMarkdown } from "mdast-util-gfm";
import { toMarkdown } from "mdast-util-to-markdown";

export interface ConvertOptions {
  // Rewrites image URLs (e.g. nanopub media URLs -> paths inside the site repo).
  rewriteSrc?: (src: string) => string;
}

export function htmlToMarkdown(html: string, opts: ConvertOptions = {}): string {
  const hast = fromHtml(html, { fragment: true });
  walkHast(hast, (el) => {
    // style="text-align: left" -> align="left", which is what the table handler reads.
    const style = String(el.properties.style ?? "");
    const align = /text-align:\s*(left|right|center)/.exec(style)?.[1];
    if ((el.tagName === "th" || el.tagName === "td") && align) el.properties.align = align;
  });

  const mdast = toMdast(hast, { handlers }) as MdastRoot;

  walkMdast(mdast, (node) => {
    if (node.type === "image" && opts.rewriteSrc) node.url = opts.rewriteSrc(node.url);
    if (node.type === "list") {
      // Tight lists unless an item really holds several blocks.
      node.spread = false;
      for (const item of node.children) item.spread = item.children.length > 1;
    }
  });

  return toMarkdown(mdast, {
    extensions: [gfmToMarkdown()],
    bullet: "-",
    rule: "-",
    emphasis: "_",
    strong: "*",
    fences: true,
    listItemIndent: "one",
  }).trim() + "\n";
}

// Plain text of the first <p>, for the post description.
export function firstParagraphText(html: string): string {
  const hast = fromHtml(html, { fragment: true });
  let found: Element | undefined;
  walkHast(hast, (el) => {
    if (!found && el.tagName === "p") found = el;
  });
  return found ? textOf(found) : "";
}

function textOf(node: ElementContent): string {
  if (node.type === "text") return node.value;
  if (node.type === "element") return node.children.map(textOf).join("");
  return "";
}

const footnoteId = (href: string) => /^#fn(.+)$/.exec(href)?.[1];

const hasClass = (el: Element, name: string) => {
  const c = el.properties.className;
  return Array.isArray(c) && c.includes(name);
};

const keepAsHtml: Handle = (state: State, node: Element) => {
  const children = state.all(node) as PhrasingContent[];
  return [{ type: "html", value: `<${node.tagName}>` }, ...children, { type: "html", value: `</${node.tagName}>` }];
};

const handlers: Record<string, Handle> = {
  sup(state, node) {
    const a = node.children.find((c): c is Element => c.type === "element" && c.tagName === "a");
    const id = a && hasClass(a, "footnote") ? footnoteId(String(a.properties.href ?? "")) : undefined;
    if (id) return { type: "footnoteReference", identifier: id, label: id };
    return keepAsHtml(state, node, undefined);
  },
  // Drop the ↩︎ back-link inside footnotes.
  a: (state, node, parent) => (hasClass(node, "reversefootnote") ? undefined : defaultHandlers.a(state, node)),
  div(state, node) {
    if (!hasClass(node, "footnotes")) return defaultHandlers.div(state, node);
    const defs: FootnoteDefinition[] = [];
    for (const li of findAll(node, (el) => el.tagName === "li")) {
      const id = /^fn(.+)$/.exec(String(li.properties.id ?? ""))?.[1];
      if (!id) continue;
      const children = state.toFlow(state.all(li)) as FootnoteDefinition["children"];
      defs.push({ type: "footnoteDefinition", identifier: id, label: id, children });
    }
    return defs;
  },
  mark: keepAsHtml,
  sub: keepAsHtml,
  u: keepAsHtml,
  kbd: keepAsHtml,
  abbr: keepAsHtml,
};

function walkHast(node: HastRoot | ElementContent | HastNode, fn: (el: Element) => void) {
  if (node.type === "element") fn(node);
  if ("children" in node) for (const c of node.children) walkHast(c, fn);
}

function findAll(node: Element, pred: (el: Element) => boolean, out: Element[] = []): Element[] {
  for (const c of node.children) {
    if (c.type !== "element") continue;
    if (pred(c)) out.push(c);
    else findAll(c, pred, out);
  }
  return out;
}

function walkMdast(node: MdastNode, fn: (n: MdastNode) => void) {
  fn(node);
  if ("children" in node) for (const c of node.children) walkMdast(c, fn);
}
