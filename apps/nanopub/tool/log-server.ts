// Throwaway request logger for figuring out what iA Writer sends to a Micropub server.
// Fakes just enough IndieAuth + Micropub for the client to keep going, and logs every
// request to stdout and to requests/<timestamp>.jsonl so they can become Go test fixtures.
//
//   bun tool/log-server.ts            (PORT=8787 by default)

import { mkdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const PORT = Number(process.env.PORT ?? 8787);
const TOKEN = "dev-token";

const logDir = join(import.meta.dir, "requests");
mkdirSync(logDir, { recursive: true });
const logFile = join(logDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);

async function readBody(req: Request): Promise<unknown> {
  const type = req.headers.get("content-type") ?? "";
  if (req.method === "GET" || req.method === "HEAD") return null;
  if (type.includes("multipart/form-data")) {
    const form = await req.formData();
    const out: Record<string, unknown[]> = {};
    for (const [k, v] of form.entries()) {
      const val =
        typeof v === "string" ? v : { file: v.name, type: v.type, size: v.size };
      (out[k] ??= []).push(val);
    }
    return { multipart: out };
  }
  const text = await req.text();
  if (type.includes("application/json")) {
    try { return { json: JSON.parse(text) }; } catch { return { raw: text }; }
  }
  if (type.includes("application/x-www-form-urlencoded")) {
    const out: Record<string, string[]> = {};
    for (const [k, v] of new URLSearchParams(text)) (out[k] ??= []).push(v);
    return { form: out };
  }
  return text ? { raw: text } : null;
}

function log(entry: Record<string, unknown>) {
  appendFileSync(logFile, JSON.stringify(entry) + "\n");
  console.log("\n" + "─".repeat(72));
  console.log(JSON.stringify(entry, null, 2));
}

const json = (data: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(data), {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });

// Home page: the discovery document iA Writer reads when you give it the site URL.
const home = (BASE: string) => `<!doctype html>
<html><head>
<meta charset="utf-8"><title>nanopub dev</title>
<link rel="micropub" href="${BASE}/micropub">
<link rel="authorization_endpoint" href="${BASE}/auth">
<link rel="token_endpoint" href="${BASE}/token">
<link rel="indieauth-metadata" href="${BASE}/.well-known/oauth-authorization-server">
</head><body>nanopub dev logger</body></html>`;

let postCount = 0;

Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    // Build links from the host the client used (ngrok sets x-forwarded-*), so discovery stays on that host.
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? `localhost:${PORT}`;
    const proto = req.headers.get("x-forwarded-proto") ?? "http";
    const BASE = `${proto}://${host}`;
    const body = await readBody(req.clone());
    log({
      at: new Date().toISOString(),
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: Object.fromEntries(req.headers),
      body,
    });

    const p = url.pathname;

    if (p === "/" ) {
      return new Response(home(BASE), {
        headers: {
          "content-type": "text/html",
          link: `<${BASE}/micropub>; rel="micropub", <${BASE}/auth>; rel="authorization_endpoint", <${BASE}/token>; rel="token_endpoint"`,
        },
      });
    }

    if (p === "/.well-known/oauth-authorization-server") {
      return json({
        issuer: `${BASE}/`,
        authorization_endpoint: `${BASE}/auth`,
        token_endpoint: `${BASE}/token`,
        code_challenge_methods_supported: ["S256"],
        scopes_supported: ["create", "update", "delete", "media"],
      });
    }

    // Fake IndieAuth: approve everything immediately.
    if (p === "/auth" && req.method === "GET") {
      const redirect = url.searchParams.get("redirect_uri");
      if (!redirect) return new Response("missing redirect_uri", { status: 400 });
      const to = new URL(redirect);
      to.searchParams.set("code", "dev-code");
      if (url.searchParams.has("state")) to.searchParams.set("state", url.searchParams.get("state")!);
      to.searchParams.set("iss", `${BASE}/`);
      return Response.redirect(to.toString(), 302);
    }
    if (p === "/auth" && req.method === "POST") {
      return json({ me: `${BASE}/` });
    }
    if (p === "/token") {
      const tok = { access_token: TOKEN, token_type: "Bearer", scope: "create update delete media", me: `${BASE}/` };
      // Old IndieAuth clients expect form-encoded unless they ask for JSON.
      if ((req.headers.get("accept") ?? "").includes("json")) return json(tok);
      return new Response(new URLSearchParams(tok as Record<string, string>).toString(), {
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });
    }

    if (p === "/micropub" && req.method === "GET") {
      const q = url.searchParams.get("q");
      if (q === "config") return json({ "media-endpoint": `${BASE}/media`, "syndicate-to": [] });
      if (q === "syndicate-to") return json({ "syndicate-to": [] });
      return json({});
    }
    if (p === "/micropub" && req.method === "POST") {
      postCount++;
      return new Response(null, { status: 201, headers: { location: `${BASE}/posts/${postCount}` } });
    }

    if (p === "/media" && req.method === "POST") {
      return new Response(null, { status: 201, headers: { location: `${BASE}/media/${Date.now()}` } });
    }

    if (p.startsWith("/posts/")) return new Response(`post ${p}`, { headers: { "content-type": "text/plain" } });

    return new Response("not found", { status: 404 });
  },
});

console.log(`nanopub logger on http://localhost:${PORT}  (log file: ${logFile})`);
