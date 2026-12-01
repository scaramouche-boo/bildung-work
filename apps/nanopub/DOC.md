# nanopub notes

- iA Writer doesn't accept localhost as a valid Micropub endpoint: the "Add Account" button stays disabled and no request reaches the server. Local testing needs a public https URL, e.g. an ngrok tunnel (`ngrok http 8787`). The check only applies to the URL typed in the form: iA Writer happily follows a discovered `rel="micropub"` link pointing at `http://localhost:8787`.
- iA Writer's first requests: `GET /` to discover endpoints, then `GET /micropub?q=config` with `Authorization: Bearer <token>` (manual token sent verbatim) and `Accept: application/json`.
- iA Writer saves the endpoint found at account setup: changing discovery links later doesn't move an existing account (re-add it).
- Publishing is a single `POST /micropub` with a JSON h-entry:
  - `name`: the document's title (first heading), removed from the content.
  - `content`: `[{ "html": "..." }]` — rendered HTML only, no Markdown source.
  - Hashtags are left inline as `<span class="hashtag">#dev</span>`; no `category` property is sent.
  - `post-status: ["draft"]` (iA Writer always requests drafts).
- After a `201`, iA Writer opens the `Location` URL in the default browser.
- Publishing the same document again sends another identical-shape `POST` (no `action: update`, no `url`): iA Writer doesn't remember the post it created. Any dedupe has to happen server-side.
- iA Writer has no "publish for real": going from draft to published must happen on the server (e.g. a private preview page at the `Location` URL with a Publish button).
- Images: iA Writer reads `media-endpoint` from `q=config`, uploads each image first (`multipart/form-data`, fields `file` + `purpose=image`, original filename e.g. `IMG_2170.jpg`), then puts the returned `Location` in `<figure><img src="…" alt="" /></figure>` in the post HTML.
- HTML iA Writer emits for the other features:
  - Code: `<pre><code class="language-go">`.
  - Footnotes: `<sup><a href="#fn1" id="fnr1" class="footnote">1</a></sup>` + `<div class="footnotes"><hr /><ol><li id="fn1">… <a class="reversefootnote">↩︎</a>`.
  - Tables: `style="text-align: left"` on cells (no `align` attribute).
  - Task lists: `<li class="task-list-item"><input class="task-list-item-checkbox" disabled type="checkbox"> <p>…</p>`.
  - No highlight markup showed up in the test post (no `<mark>`, no `==`).

## Architecture (decided 2026-12-01)

- Site stays on GitHub Pages (static, $0). nanopub runs as a Cloudflare Worker (free tier), found via `<link rel="micropub">` on the site (`MICROPUB_ENDPOINT` in the site's `src/consts.ts`).
- **No server-side drafts.** The site repo is public, so anything committed is readable on GitHub and stays in history even if deleted. Drafting happens in iA Writer; sending a post publishes it. iA Writer's `post-status: draft` is ignored.
- Posts are committed as `.md` files to `src/content/blog` via the GitHub contents API, frontmatter matching the site schema: `title`, `description` (generated from the first paragraph, ~160 chars), `pubDate`, `tags`. No database.
- iA Writer's HTML is converted to Markdown (fenced code for Shiki, GFM footnotes/tables/task lists) so posts render like hand-written ones. Elements with no Markdown syntax (`mark`, `sub`, `sup`, …) stay inline HTML. MDX was rejected: raw HTML in MDX must be valid JSX.
- The title (slug) identifies a post across re-sends: same title updates the body and tags in place and sets `updatedDate`; other frontmatter (including hand edits) is kept; identical content makes no commit. Changing the title creates a new post; renames and deletions are done in the repo.
- Images go to `src/assets/media/<sha256-prefix>.<ext>` (Astro optimizes them), referenced relatively from the post. They're committed on upload, before the post. EXIF/XMP/IPTC and PNG text chunks are stripped (phone photos carry GPS); JPEG orientation is kept. Type is sniffed from magic bytes.
- After a commit, iA Writer opens nanopub's `/status/<slug>?commit=<sha>` page, which polls the GitHub Actions run for that commit and redirects to the live post once the deploy succeeds (or links to the failed run).
- Idea: an iA Writer preview template using the blog's CSS, so iA Writer's own preview matches the site.
- iA Writer sends the file name as `name` (not the first heading). Daily notes are named `DD.MM.YYYY -- Title` (an Apple Shortcut creates them); nanopub takes the date as `pubDate` and the rest as `title` and slug. `--`, `—` and `–` all work as the separator; a missing year means the current year. Other names are used as-is with the time of posting.
- Old file names had a trailing line break (from the Shortcut), which iA Writer sent as `?` at the end of the title. Fixed in the Shortcut and in existing files (2026-12-01).
