// nanopub: a Micropub endpoint for iA Writer, running as a Cloudflare Worker.
// Sending a post from iA Writer publishes it: there are no server-side drafts, because the
// site repo is public and anything committed there is readable (and stays in history).
//
// GET  /                      discovery: rel="micropub" link (so the Worker URL itself can be given to iA Writer)
// GET  /micropub?q=config      advertises the media endpoint
// POST /media                  iA Writer uploads images here first; committed (metadata stripped) to MEDIA_DIR
// POST /micropub               commits the post to CONTENT_DIR (new, or an update of the post with that title)
// GET  /status/:slug?commit=   page iA Writer opens after posting: waits for the Pages deploy, then redirects to the post
// GET  /status/:slug/run?commit=  JSON polled by that page
//
// /micropub and POST /media need `Authorization: Bearer MICROPUB_TOKEN`.
// The status endpoints only expose the state of the public repo's Actions runs.

import { GitHubStore, type Store } from "./github";
import { mediaName, relativePath, sniffType, stripMetadata } from "./media";
import { InvalidEntry, escapeHtml, fromFile, isSlug, postFromEntry, replaceBody, setFrontmatter, slugify, toFile } from "./post";

export interface Env {
  MICROPUB_TOKEN: string; // secret: the token entered in iA Writer
  GITHUB_TOKEN: string; // secret: fine-grained token with Contents read/write on the site repo
  GITHUB_REPO: string; // "owner/repo"
  GITHUB_BRANCH: string;
  CONTENT_DIR: string; // the blog collection, e.g. "src/content/blog"
  MEDIA_DIR: string; // where images go, e.g. "src/assets/media" (Astro optimizes images referenced from Markdown)
  SITE_URL: string; // e.g. "https://bildung.work"
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const store = new GitHubStore({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPO, branch: env.GITHUB_BRANCH });
    const started = Date.now();
    const res = await handle(req, env, store);
    // One line per request in Workers Logs / `wrangler tail`. Never logs the Authorization header.
    const url = new URL(req.url);
    console.log(JSON.stringify({
      method: req.method,
      path: url.pathname,
      query: url.search,
      status: res.status,
      ms: Date.now() - started,
      ua: req.headers.get("user-agent"),
      type: req.headers.get("content-type"),
      auth: req.headers.has("authorization"),
      location: res.headers.get("location"),
    }));
    return res;
  },
};

const MEDIA_NAME = /^[0-9a-f]{16}\.(?:jpg|png|gif|webp)$/;
const COMMIT = /^[0-9a-f]{40}$/;
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;

export async function handle(req: Request, env: Env, store: Store, now = new Date()): Promise<Response> {
  const url = new URL(req.url);
  const contentDir = env.CONTENT_DIR.replace(/\/+$/, "");
  const mediaDir = env.MEDIA_DIR.replace(/\/+$/, "");
  const postPath = (slug: string) => `${contentDir}/${slug}.md`;
  const liveUrl = (slug: string) => `${env.SITE_URL.replace(/\/+$/, "")}/${slug}/`;

  try {
    // ── Discovery ───────────────────────────────────────────────────────────
    // Lets iA Writer be pointed at this Worker's own URL, not only at the blog.
    if (url.pathname === "/" && (req.method === "GET" || req.method === "HEAD")) {
      const endpoint = `${url.origin}/micropub`;
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><title>nanopub</title><link rel="micropub" href="${endpoint}"></head><body>nanopub</body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8", link: `<${endpoint}>; rel="micropub"` } },
      );
    }

    // ── Micropub ────────────────────────────────────────────────────────────
    if (url.pathname === "/micropub") {
      if (!safeEqual(bearer(req) ?? "", env.MICROPUB_TOKEN)) return error(401, "unauthorized");

      if (req.method === "GET") {
        const q = url.searchParams.get("q");
        if (q === "config") return json({ "media-endpoint": `${url.origin}/media`, "syndicate-to": [] });
        if (q === "syndicate-to") return json({ "syndicate-to": [] });
        return json({});
      }

      if (req.method === "POST") {
        if (!(req.headers.get("content-type") ?? "").includes("application/json")) {
          return error(415, "invalid_request", "only JSON h-entry is supported");
        }
        // Image URLs we handed out from /media become paths inside the repo, relative to the post.
        const rewriteSrc = (src: string) => {
          const name = src.startsWith(`${url.origin}/media/`) ? src.slice(url.origin.length + 7) : "";
          return MEDIA_NAME.test(name) ? relativePath(contentDir, `${mediaDir}/${name}`) : src;
        };
        const post = postFromEntry(await req.json(), now, { rewriteSrc });
        const slug = slugify(post.title) || `post-${now.getTime()}`;
        const label = post.title || slug;

        // iA Writer sends a fresh POST every time with no reference to earlier ones, so the
        // title (-> slug) identifies the post:
        //   new title        -> new post
        //   existing post    -> body and tags replaced in place, updatedDate set, other frontmatter kept
        //   nothing changed  -> no commit
        let commit: string | undefined;
        const existing = await store.get(postPath(slug));
        if (!existing) {
          commit = await store.put(postPath(slug), toFile(post), `Publish: ${label}`);
        } else {
          const old = fromFile(existing.content);
          const unchanged = old.body === post.body.trim() && old.tags.join() === post.tags.join();
          if (!unchanged) {
            let text = setFrontmatter(existing.content, "tags", post.tags);
            text = setFrontmatter(text, "updatedDate", now.toISOString());
            commit = await store.put(postPath(slug), replaceBody(text, post.body), `Update: ${label}`, existing.sha);
          }
        }
        // iA Writer opens this URL in the browser.
        const location = commit ? `${url.origin}/status/${slug}?commit=${commit}` : liveUrl(slug);
        return new Response(null, { status: 201, headers: { location } });
      }
      return error(405, "invalid_request");
    }

    // ── Media ───────────────────────────────────────────────────────────────
    if (url.pathname === "/media" && req.method === "POST") {
      if (!safeEqual(bearer(req) ?? "", env.MICROPUB_TOKEN)) return error(401, "unauthorized");
      const file = (await req.formData()).get("file");
      if (!(file instanceof File)) return error(400, "invalid_request", "missing file");
      if (file.size > MAX_MEDIA_BYTES) return error(413, "invalid_request", "file too large");
      const raw = new Uint8Array(await file.arrayBuffer());
      const type = sniffType(raw);
      if (!type) return error(415, "invalid_request", "only JPEG, PNG, GIF and WebP images are supported");

      const bytes = stripMetadata(raw, type);
      const name = await mediaName(bytes, type);
      const path = `${mediaDir}/${name}`;
      if (!(await store.get(path))) await store.put(path, bytes, `Add media: ${name}`);
      // iA Writer puts this URL in the post; it's rewritten to a repo path when the post arrives.
      return new Response(null, { status: 201, headers: { location: `${url.origin}/media/${name}` } });
    }

    // ── Deploy status ───────────────────────────────────────────────────────
    const st = /^\/status\/([^/]+)(\/run)?$/.exec(url.pathname);
    if (st && req.method === "GET") {
      const [, slug, run] = st;
      const commit = url.searchParams.get("commit") ?? "";
      if (!isSlug(slug) || !COMMIT.test(commit)) return new Response("not found", { status: 404 });

      if (run) {
        const r = await store.workflowRun(commit);
        const state = !r ? "pending"
          : r.status !== "completed" ? "building"
          : r.conclusion === "success" ? "live"
          : "failed";
        return json({ state, run: r?.html_url ?? null }, 200, { "cache-control": "no-store" });
      }
      return statusPage(slug, commit, liveUrl(slug));
    }

    return new Response("not found", { status: 404 });
  } catch (e) {
    if (e instanceof InvalidEntry) return error(400, "invalid_request", e.message);
    console.error(e);
    return error(500, "server_error");
  }
}

function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : null;
}

function safeEqual(a: string, b: string): boolean {
  if (!b) return false; // an unset secret never matches
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < y.length; i++) diff |= (x[i] ?? 0) ^ y[i];
  return diff === 0;
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });

const error = (status: number, error: string, error_description?: string) =>
  json(error_description ? { error, error_description } : { error }, status);

// Polls /status/:slug/run until the deploy for this commit finishes, then goes to the post.
function statusPage(slug: string, commit: string, live: string): Response {
  const cfg = JSON.stringify({ poll: `/status/${slug}/run?commit=${commit}`, live: `${live}?v=${commit.slice(0, 7)}` });
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Publishing · nanopub</title>
<style>
:root{color-scheme:light dark;--fg:#1a1a1a;--bg:#fbfbf9;--muted:#6b6b6b;--accent:#2457d6;--danger:#b3261e}
@media (prefers-color-scheme:dark){:root{--fg:#e8e8e6;--bg:#181818;--muted:#9a9a9a;--accent:#7ea2ff;--danger:#ff8a80}}
body{margin:0 auto;max-width:36rem;padding:3rem 1rem;font:1.05rem/1.6 system-ui,sans-serif;color:var(--fg);background:var(--bg)}
a{color:var(--accent)}.muted{color:var(--muted);font-size:.9rem}.failed{color:var(--danger)}
</style></head><body>
<h1 id="title">Publishing…</h1>
<p id="msg">Committed. Waiting for the site to rebuild; this page opens the post when it’s live.</p>
<p class="muted"><a href="${escapeHtml(live)}">${escapeHtml(live)}</a></p>
<script>
const cfg = ${cfg.replace(/</g, "\\u003c")};
const $ = (id) => document.getElementById(id);
const started = Date.now();
async function tick() {
  try {
    const r = await (await fetch(cfg.poll, { cache: "no-store" })).json();
    if (r.state === "live") { location.replace(cfg.live); return; }
    if (r.state === "failed") {
      $("title").textContent = "Build failed";
      $("title").className = "failed";
      const a = document.createElement("a");
      a.href = r.run; a.textContent = "See the GitHub Actions run";
      $("msg").replaceChildren("The site didn’t deploy. ", a, ".");
      return;
    }
    $("msg").textContent = r.state === "building" ? "Building the site…" : "Waiting for the deploy to start…";
  } catch {}
  if (Date.now() - started > 15 * 60 * 1000) { $("msg").textContent = "Still not deployed after 15 minutes. Check GitHub Actions."; return; }
  setTimeout(tick, 4000);
}
tick();
</script>
</body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
