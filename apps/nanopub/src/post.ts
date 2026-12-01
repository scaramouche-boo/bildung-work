// iA Writer's Micropub h-entry -> a post file for the site's `blog` collection, and back.
//
// File format (matches bildung-work/src/content.config.ts):
//   ---
//   title: "…"
//   description: "…"
//   pubDate: "2026-11-30"   (from a "DD.MM.YYYY -- Title" name, else the time of posting)
//   tags: ["dev"]
//   updatedDate: "…"   (added when the post is re-sent with changes)
//   ---
//
//   Markdown body

import { firstParagraphText, htmlToMarkdown, type ConvertOptions } from "./markdown";

export interface Post {
  title: string;
  description: string;
  pubDate: string; // ISO 8601
  tags: string[];
  body: string; // Markdown
}

export class InvalidEntry extends Error {}

// iA Writer sends: { type: ["h-entry"], properties: { name: [..], content: [{ html }], "post-status": ["draft"] } }
// Hashtags arrive inline as <span class="hashtag">#tag</span>; there is no `category` property.
// iA Writer always asks for `post-status: draft`; that's ignored: sending a post publishes it.
export function postFromEntry(entry_: unknown, now: Date, convert: ConvertOptions = {}): Post {
  const entry = entry_ as { type?: unknown; properties?: Record<string, unknown[]> };
  if (!Array.isArray(entry?.type) || !entry.type.includes("h-entry") || typeof entry.properties !== "object") {
    throw new InvalidEntry("expected a JSON h-entry");
  }
  const props = entry.properties;

  const name = typeof props.name?.[0] === "string" ? props.name[0].trim() : "";
  const { title, date } = parseTitle(name, now);
  const content = props.content?.[0];
  let html: string;
  if (typeof content === "string") html = `<p>${escapeHtml(content)}</p>`;
  else if (content && typeof content === "object" && "html" in content && typeof content.html === "string") html = content.html;
  else throw new InvalidEntry("missing content");

  const { html: stripped, tags: hashtags } = extractHashtags(html);
  const categories = (props.category ?? []).filter((c): c is string => typeof c === "string");
  const tags = [...new Set([...categories, ...hashtags].map((t) => t.toLowerCase()))];

  return {
    title,
    description: summarize(firstParagraphText(stripped)),
    pubDate: date ?? now.toISOString(),
    tags,
    body: htmlToMarkdown(stripped, convert),
  };
}

// iA Writer sends the file name as `name`. Daily notes are named "DD.MM.YYYY -- Title"
// (or "DD.MM -- Title", taking the current year): the date becomes pubDate, the rest the title.
export function parseTitle(name: string, now: Date): { title: string; date?: string } {
  const m = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?\s*(?:--|—|–)\s*(.+)$/.exec(name);
  if (!m) return { title: name };
  const [, d, mo, y, rest] = m;
  const year = y ? Number(y) : now.getUTCFullYear();
  const day = Number(d), month = Number(mo);
  const valid = new Date(Date.UTC(year, month - 1, day));
  if (valid.getUTCMonth() !== month - 1 || valid.getUTCDate() !== day) return { title: name };
  const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { title: rest.trim(), date };
}

// Pulls #tags out of iA Writer's hashtag spans and drops paragraphs left empty.
export function extractHashtags(html: string): { html: string; tags: string[] } {
  const tags: string[] = [];
  const stripped = html
    .replace(/<span class="hashtag">#([^<]+)<\/span>/g, (_, tag: string) => {
      tags.push(tag.trim());
      return "";
    })
    .replace(/<p>\s*<\/p>\n?/g, "");
  return { html: stripped, tags };
}

// First ~160 characters of the opening paragraph, cut at a word boundary.
export function summarize(text: string, max = 160): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2)).replace(/[\s,;:.–-]+$/, "")}…`;
}

export function slugify(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
}

export const isSlug = (s: string) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);

export function toFile(p: Post): string {
  const fm = [
    `title: ${JSON.stringify(p.title)}`,
    `description: ${JSON.stringify(p.description)}`,
    `pubDate: ${JSON.stringify(p.pubDate)}`,
    `tags: ${JSON.stringify(p.tags)}`,
  ].join("\n");
  return `---\n${fm}\n---\n\n${p.body.trim()}\n`;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

// Reads the simple `key: value` frontmatter nanopub writes. Tolerates hand edits:
// values that aren't JSON are kept as plain strings.
export function fromFile(text: string): Post {
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error("no frontmatter");
  const fm: Record<string, unknown> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0 || /^\s/.test(line)) continue;
    const raw = line.slice(i + 1).trim();
    let value: unknown = raw;
    try { value = JSON.parse(raw); } catch {}
    fm[line.slice(0, i).trim()] = value;
  }
  return {
    title: String(fm.title ?? ""),
    description: String(fm.description ?? ""),
    pubDate: String(fm.pubDate ?? ""),
    tags: Array.isArray(fm.tags) ? fm.tags.map(String) : [],
    body: text.slice(m[0].length).replace(/^\r?\n/, "").trimEnd(),
  };
}

// Changes one frontmatter key in place, leaving everything else (including hand edits) untouched.
export function setFrontmatter(text: string, key: string, value: unknown): string {
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error("no frontmatter");
  const line = `${key}: ${JSON.stringify(value)}`;
  const lines = m[1].split(/\r?\n/);
  const i = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (i >= 0) lines[i] = line;
  else lines.push(line);
  return `---\n${lines.join("\n")}\n---\n${text.slice(m[0].length)}`;
}

// Swaps the Markdown body, keeping the frontmatter exactly as it is.
export function replaceBody(text: string, body: string): string {
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error("no frontmatter");
  return `${text.slice(0, m[0].length)}\n${body.trim()}\n`;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
