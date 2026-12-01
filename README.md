# bildung.work

Monorepo for [bildung.work](https://bildung.work) (Bun workspaces).

| Path | What | Deploys |
|---|---|---|
| [`apps/site`](apps/site) | The Astro blog | GitHub Pages, on push to `main` touching `apps/site/**` |
| [`apps/nanopub`](apps/nanopub) | Micropub endpoint for publishing from iA Writer (Cloudflare Worker) | `bun run deploy` |

## Commands (from the repo root)

```sh
bun install        # all workspaces
bun run dev        # site dev server
bun run build      # site build
bun run lint       # site lint (biome)
bun run test       # nanopub tests
bun run check      # nanopub type-check
bun run deploy     # deploy nanopub to Cloudflare (wrangler deploy --secrets-file apps/nanopub/.env)
```

Publishing flow: iA Writer → nanopub (`launchpad.bildung.work`) → commit to `apps/site/src/content/blog` → GitHub Pages rebuild. Details in [apps/nanopub/README.md](apps/nanopub/README.md) and [apps/nanopub/DOC.md](apps/nanopub/DOC.md).
