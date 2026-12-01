import { describe, expect, test } from "bun:test";
import { handle, type Env } from "../src/index";
import type { Store, StoredFile, WorkflowRun } from "../src/github";
import { decodeBase64, encodeBase64 } from "../src/github";
import { htmlToMarkdown } from "../src/markdown";
import { relativePath, stripJpeg } from "../src/media";
import { fromFile, parseTitle, setFrontmatter, slugify, summarize } from "../src/post";
import firstPost from "./fixtures/ia-writer-post.json";
import kitchenSink from "./fixtures/ia-writer-kitchen-sink.json";

const env: Env = {
  MICROPUB_TOKEN: "secret-token",
  GITHUB_TOKEN: "unused",
  GITHUB_REPO: "me/site",
  GITHUB_BRANCH: "main",
  CONTENT_DIR: "src/content/blog",
  MEDIA_DIR: "src/assets/media",
  SITE_URL: "https://bildung.work",
};

class MemoryStore implements Store {
  files = new Map<string, { content: string | Uint8Array; sha: string }>();
  commits: { sha: string; message: string }[] = [];
  runs = new Map<string, WorkflowRun>();
  private n = 0;
  async get(path: string): Promise<StoredFile | null> {
    const f = this.files.get(path);
    return f ? { content: typeof f.content === "string" ? f.content : "", sha: f.sha } : null;
  }
  async getBytes(path: string) {
    const f = this.files.get(path);
    return f ? (typeof f.content === "string" ? new TextEncoder().encode(f.content) : f.content) : null;
  }
  async put(path: string, content: string | Uint8Array, message: string, sha?: string) {
    const cur = this.files.get(path);
    if (cur && cur.sha !== sha) throw new Error("sha mismatch");
    if (!cur && sha) throw new Error("sha for missing file");
    this.files.set(path, { content, sha: `blob${++this.n}` });
    const commit = this.n.toString(16).padStart(40, "0");
    this.commits.push({ sha: commit, message });
    return commit;
  }
  async delete(path: string, sha: string, message: string) {
    if (this.files.get(path)?.sha !== sha) throw new Error("sha mismatch");
    this.files.delete(path);
    this.commits.push({ sha: "", message });
  }
  async workflowRun(commit: string) { return this.runs.get(commit) ?? null; }
  text(path: string) {
    const c = this.files.get(path)?.content;
    if (typeof c !== "string") throw new Error(`no text file at ${path}`);
    return c;
  }
}

const BASE = "https://nanopub.example.workers.dev";
const SLUG = "bildung-work-v2";
const PATH = `src/content/blog/${SLUG}.md`;

const postEntry = (body: unknown = firstPost, token = env.MICROPUB_TOKEN) =>
  new Request(`${BASE}/micropub`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });

const upload = (bytes: Uint8Array, type = "image/jpeg", token = env.MICROPUB_TOKEN) => {
  const fd = new FormData();
  fd.set("file", new File([bytes], "IMG_2170.jpg", { type }));
  fd.set("purpose", "image");
  return new Request(`${BASE}/media`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: fd });
};

const withHtml = (html: string) => {
  const e = structuredClone(firstPost);
  e.properties.content[0].html = html;
  return e;
};

// A tiny JPEG-shaped file: SOI, APP0, APP1 (EXIF with orientation 6 + fake GPS text), SOS + data, EOI.
function fakeIphoneJpeg(): Uint8Array {
  const tiff = [
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ];
  const gps = [...new TextEncoder().encode("GPS 48.8566N 2.3522E")];
  const app1Body = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff, ...gps];
  const app0Body = [0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const seg = (m: number, body: number[]) => [0xff, m, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
  return new Uint8Array([0xff, 0xd8, ...seg(0xe0, app0Body), ...seg(0xe1, app1Body), 0xff, 0xda, 0x00, 0x02, 1, 2, 3, 0xff, 0xd9]);
}

describe("micropub endpoint", () => {
  test("/ advertises the endpoint for discovery", async () => {
    const res = await handle(new Request(`${BASE}/`), env, new MemoryStore());
    expect(res.status).toBe(200);
    expect(res.headers.get("link")).toBe(`<${BASE}/micropub>; rel="micropub"`);
    expect(await res.text()).toContain(`<link rel="micropub" href="${BASE}/micropub">`);
  });

  test("rejects a wrong token", async () => {
    expect((await handle(postEntry(firstPost, "nope"), env, new MemoryStore())).status).toBe(401);
  });

  test("q=config advertises the media endpoint", async () => {
    const req = new Request(`${BASE}/micropub?q=config`, { headers: { authorization: "Bearer secret-token" } });
    const res = await handle(req, env, new MemoryStore());
    expect(await res.json()).toEqual({ "media-endpoint": `${BASE}/media`, "syndicate-to": [] });
  });

  test("publishes iA Writer's post (ignoring its draft request) and points at the status page", async () => {
    const store = new MemoryStore();
    const res = await handle(postEntry(), env, store, new Date("2026-12-01T12:00:00Z"));
    expect(res.status).toBe(201);
    const commit = store.commits[0].sha;
    expect(res.headers.get("location")).toBe(`${BASE}/status/${SLUG}?commit=${commit}`);
    expect(store.commits[0].message).toBe("Publish: bildung.work v2?");

    const text = store.text(PATH);
    expect(text.startsWith(`---
title: "bildung.work v2?"
description: "Dear reader, please excuse the roughness of my prose. The editing process is, we surely both agree, extremely important to the quality and brillance of any…"
pubDate: "2026-11-30"
tags: ["dev"]
---

## Writings section

> Dear reader,`)).toBe(true);
    expect(text).not.toContain("draft");
    expect(text).not.toContain("hashtag");
    expect(text).toContain("`launchpad.bildung.work`");
  });

  test("re-sending a post updates it in place", async () => {
    const store = new MemoryStore();
    await handle(postEntry(), env, store, new Date("2026-12-01T12:00:00Z"));
    // A hand edit in the repo after publishing.
    store.files.get(PATH)!.content = setFrontmatter(store.text(PATH), "description", "my own description");

    const edited = withHtml('<p><span class="hashtag">#dev</span> <span class="hashtag">#meta</span></p>\n<p>fixed a typo</p>');
    const res = await handle(postEntry(edited), env, store, new Date("2026-12-03T09:00:00Z"));
    expect(res.headers.get("location")).toBe(`${BASE}/status/${SLUG}?commit=${store.commits.at(-1)!.sha}`);
    expect(store.files.size).toBe(1);
    expect(store.commits.at(-1)!.message).toBe("Update: bildung.work v2?");

    const text = store.text(PATH);
    expect(fromFile(text)).toMatchObject({
      pubDate: "2026-11-30", // original publication date kept
      description: "my own description", // hand edit kept
      tags: ["dev", "meta"],
      body: "fixed a typo",
    });
    expect(text).toContain('updatedDate: "2026-12-03T09:00:00.000Z"');
  });

  test("re-sending unchanged content makes no commit and goes straight to the post", async () => {
    const store = new MemoryStore();
    await handle(postEntry(), env, store);
    const res = await handle(postEntry(), env, store);
    expect(res.status).toBe(201);
    expect(res.headers.get("location")).toBe(`https://bildung.work/${SLUG}/`);
    expect(store.commits).toHaveLength(1);
  });

  test("rejects non-JSON bodies and non-entries", async () => {
    const store = new MemoryStore();
    const formReq = new Request(`${BASE}/micropub`, {
      method: "POST",
      headers: { authorization: "Bearer secret-token", "content-type": "application/x-www-form-urlencoded" },
      body: "h=entry&content=hi",
    });
    expect((await handle(formReq, env, store)).status).toBe(415);
    expect((await handle(postEntry({ type: ["h-card"], properties: {} }), env, store)).status).toBe(400);
    expect(store.files.size).toBe(0);
  });
});

describe("deploy status", () => {
  test("reports pending -> building -> live/failed for the commit's Actions run", async () => {
    const store = new MemoryStore();
    const commit = "a".repeat(40);
    const poll = async () => (await (await handle(new Request(`${BASE}/status/${SLUG}/run?commit=${commit}`), env, store)).json()) as { state: string; run: string | null };

    expect(await poll()).toEqual({ state: "pending", run: null });
    store.runs.set(commit, { status: "in_progress", conclusion: null, html_url: "https://github.com/run/1" });
    expect(await poll()).toEqual({ state: "building", run: "https://github.com/run/1" });
    store.runs.set(commit, { status: "completed", conclusion: "success", html_url: "https://github.com/run/1" });
    expect((await poll()).state).toBe("live");
    store.runs.set(commit, { status: "completed", conclusion: "failure", html_url: "https://github.com/run/1" });
    expect((await poll()).state).toBe("failed");
  });

  test("status page polls the run and knows the live URL", async () => {
    const commit = "b".repeat(40);
    const html = await (await handle(new Request(`${BASE}/status/${SLUG}?commit=${commit}`), env, new MemoryStore())).text();
    expect(html).toContain(`/status/${SLUG}/run?commit=${commit}`);
    expect(html).toContain(`https://bildung.work/${SLUG}/?v=bbbbbbb`);
  });

  test("rejects bad slugs and commits", async () => {
    const store = new MemoryStore();
    expect((await handle(new Request(`${BASE}/status/..%2Fx?commit=${"a".repeat(40)}`), env, store)).status).toBe(404);
    expect((await handle(new Request(`${BASE}/status/${SLUG}?commit=main`), env, store)).status).toBe(404);
  });
});

describe("iA Writer HTML -> Markdown", () => {
  test("kitchen-sink post converts to the site's Markdown flavor", () => {
    const md = htmlToMarkdown(kitchenSink.properties.content[0].html);
    expect(md).toBe(`Hey claude!

> Thanks for helping me!

We’re making[^1]

\`\`\`go
${"package main "}

import "fmt"

func main() {
    return
}
\`\`\`

| hello | you good?        |
| :---- | :--------------- |
| :DD   | drink some water |

- [ ] take out the trash
- [ ] do the dishes
- [ ] fold my clothes
- [ ] buy new neckties

  ![](http://localhost:8787/media/1796128973799)

[^1]: a lot of progress today
`);
  });

  test("elements without Markdown syntax stay as inline HTML", () => {
    expect(htmlToMarkdown("<p>a <mark>b</mark> H<sub>2</sub>O x<sup>2</sup></p>")).toBe("a <mark>b</mark> H<sub>2</sub>O x<sup>2</sup>\n");
  });
});

describe("media", () => {
  test("strips EXIF but keeps orientation", () => {
    const out = stripJpeg(fakeIphoneJpeg());
    const s = String.fromCharCode(...out);
    expect(s).not.toContain("GPS");
    expect(s).toContain("JFIF");
    expect(s).toContain("Exif");
    // Orientation entry (tag 0x0112, SHORT, value 6) survives.
    expect(s).toContain(String.fromCharCode(0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06));
    expect(out.slice(-5)).toEqual(new Uint8Array([1, 2, 3, 0xff, 0xd9]));
  });

  test("upload -> post references the image inside the repo", async () => {
    const store = new MemoryStore();
    const up = await handle(upload(fakeIphoneJpeg()), env, store);
    expect(up.status).toBe(201);
    const imgUrl = up.headers.get("location")!;
    const name = imgUrl.split("/").pop()!;
    expect(imgUrl).toMatch(/^https:\/\/nanopub\.example\.workers\.dev\/media\/[0-9a-f]{16}\.jpg$/);

    const stored = await store.getBytes(`src/assets/media/${name}`);
    expect(String.fromCharCode(...stored!)).not.toContain("GPS");

    // Same image again: stored once.
    await handle(upload(fakeIphoneJpeg()), env, store);
    expect(store.commits.filter((c) => c.message.startsWith("Add media"))).toHaveLength(1);

    const entry = structuredClone(kitchenSink);
    entry.properties.content[0].html = entry.properties.content[0].html.replace("http://localhost:8787/media/1796128973799", imgUrl);
    await handle(postEntry(entry), env, store);
    expect(store.text("src/content/blog/hey-claude.md")).toContain(`![](../../assets/media/${name})`);
  });

  test("rejects unauthenticated and non-image uploads", async () => {
    const store = new MemoryStore();
    expect((await handle(upload(fakeIphoneJpeg(), "image/jpeg", "nope"), env, store)).status).toBe(401);
    expect((await handle(upload(new TextEncoder().encode("%PDF-1.7"), "application/pdf"), env, store)).status).toBe(415);
    // A non-image disguised as a JPEG is refused too.
    expect((await handle(upload(new TextEncoder().encode("<script>"), "image/jpeg"), env, store)).status).toBe(415);
    expect(store.files.size).toBe(0);
  });
});

describe("helpers", () => {
  test("slugify", () => {
    expect(slugify("bildung.work v2?")).toBe(SLUG);
    expect(slugify("Ennemis avec élégance")).toBe("ennemis-avec-elegance");
    expect(slugify("???")).toBe("");
  });

  test("parseTitle splits the daily-note date from the title", () => {
    const now = new Date("2026-12-01T12:00:00Z");
    expect(parseTitle("30.11.2026 -- On writing stories", now)).toEqual({ title: "On writing stories", date: "2026-11-30" });
    expect(parseTitle("19.09 — Strong emotionality", now)).toEqual({ title: "Strong emotionality", date: "2026-09-19" });
    expect(parseTitle("02.01.2027 -- A -- B", now)).toEqual({ title: "A -- B", date: "2027-01-02" });
    expect(parseTitle("31.02.2026 -- Not a date", now)).toEqual({ title: "31.02.2026 -- Not a date" });
    expect(parseTitle("Startups that I could work at", now)).toEqual({ title: "Startups that I could work at" });
  });

  test("posts without a date in the name use the time of posting", async () => {
    const store = new MemoryStore();
    const entry = structuredClone(firstPost);
    entry.properties.name = ["Startups that I could work at"];
    await handle(postEntry(entry), env, store, new Date("2026-12-01T12:00:00Z"));
    expect(fromFile(store.text("src/content/blog/startups-that-i-could-work-at.md")).pubDate).toBe("2026-12-01T12:00:00.000Z");
  });

  test("summarize", () => {
    expect(summarize("short one")).toBe("short one");
    expect(summarize("word ".repeat(50)).length).toBeLessThanOrEqual(161);
  });

  test("relativePath", () => {
    expect(relativePath("src/content/blog", "src/assets/media/a.jpg")).toBe("../../assets/media/a.jpg");
  });

  test("fromFile tolerates hand-written YAML", () => {
    const p = fromFile(`---\ntitle: about\npubDate: "Sun Feb 22 2026"\ndescription: "x"\n---\nHello`);
    expect(p).toMatchObject({ title: "about", pubDate: "Sun Feb 22 2026", body: "Hello" });
  });

  test("base64 round-trips UTF-8 and large binaries", () => {
    const s = "brillance – ‘iA Writer’ ;) é 日本";
    expect(decodeBase64(encodeBase64(s))).toBe(s);
    const big = new Uint8Array(200_000).map((_, i) => i % 251);
    expect(Uint8Array.from(atob(encodeBase64(big)), (c) => c.charCodeAt(0))).toEqual(big);
  });
});
