# nanopub - tiny micropub server

> [!WARNING]
> It is most probably not conformant to the [W3C specification](https://www.w3.org/TR/micropub). The scope of that project is limited to making it possible to publish on my blog from [iA Writer](https://ia.net/writer).

This is a micropub server used for [bildung.work](https://bildung.work). It runs as a Cloudflare Worker (`launchpad.bildung.work`) and publishes by committing Markdown to `apps/site` in this repo through the GitHub API; GitHub Pages rebuilds the site.

Sending a post from iA Writer publishes it (no server-side drafts: the site repo is public). Re-sending a post with the same title updates it. See [DOC.md](DOC.md) for what iA Writer sends and the design decisions.

## Setup

1. Create a fine-grained GitHub token for this repo: Contents read/write, Actions read-only.
2. `wrangler.toml` holds the non-secret config (`GITHUB_REPO`, `CONTENT_DIR`, `MEDIA_DIR`, `SITE_URL`, the custom domain). Then, from the repo root:
   ```sh
   bun install
   cp apps/nanopub/.env.example apps/nanopub/.env   # fill in MICROPUB_TOKEN and GITHUB_TOKEN (gitignored)
   bunx --cwd apps/nanopub wrangler login
   bun run deploy                                    # wrangler deploy --secrets-file .env
   ```
3. The site advertises the endpoint through `MICROPUB_ENDPOINT` in `apps/site/src/consts.ts`.
4. In iA Writer, add a Micropub account with `https://bildung.work` and `MICROPUB_TOKEN` ("Enter Token Manually").

## Development

- `bun run test` / `bun run check` (from the repo root, or `bun test` / `bun run check` here) run the tests and type-check. Fixtures are real iA Writer requests in `test/fixtures/`.
- `bunx wrangler tail` (here) streams the Worker's request logs.
- `tool/log-server.ts` is a throwaway server that logs whatever a Micropub client sends. iA Writer refuses `localhost` URLs, so expose it with `ngrok http 8787`.
