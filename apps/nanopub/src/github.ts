// Minimal file store on top of the GitHub contents API.

export interface StoredFile {
  content: string;
  sha: string;
}

export interface Store {
  get(path: string): Promise<StoredFile | null>;
  getBytes(path: string): Promise<Uint8Array | null>;
  // Returns the commit SHA.
  put(path: string, content: string | Uint8Array, message: string, sha?: string): Promise<string>;
  delete(path: string, sha: string, message: string): Promise<void>;
  workflowRun(commit: string): Promise<WorkflowRun | null>;
}

export interface WorkflowRun {
  status: string; // queued | in_progress | completed | …
  conclusion: string | null; // success | failure | cancelled | …
  html_url: string;
}

export class GitHubStore implements Store {
  constructor(
    private opts: { token: string; repo: string; branch: string; fetch?: typeof fetch },
  ) {}

  private url(path: string) {
    const p = path.split("/").map(encodeURIComponent).join("/");
    return `https://api.github.com/repos/${this.opts.repo}/contents/${p}`;
  }

  private async call(url: string, init: RequestInit = {}, accept = "application/vnd.github+json") {
    return (this.opts.fetch ?? fetch)(url, {
      ...init,
      headers: {
        accept,
        authorization: `Bearer ${this.opts.token}`,
        "user-agent": "nanopub",
        "x-github-api-version": "2022-11-28",
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
  }

  async get(path: string): Promise<StoredFile | null> {
    const res = await this.call(`${this.url(path)}?ref=${encodeURIComponent(this.opts.branch)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub GET ${path}: ${res.status} ${await res.text()}`);
    const data = (await res.json()) as { content: string; sha: string };
    return { content: decodeBase64(data.content), sha: data.sha };
  }

  // Raw media type: works for files over 1 MB, where the JSON response leaves `content` empty.
  async getBytes(path: string): Promise<Uint8Array | null> {
    const res = await this.call(`${this.url(path)}?ref=${encodeURIComponent(this.opts.branch)}`, {}, "application/vnd.github.raw+json");
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub GET ${path}: ${res.status} ${await res.text()}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async put(path: string, content: string | Uint8Array, message: string, sha?: string) {
    const res = await this.call(this.url(path), {
      method: "PUT",
      body: JSON.stringify({ message, content: encodeBase64(content), branch: this.opts.branch, ...(sha && { sha }) }),
    });
    if (!res.ok) throw new Error(`GitHub PUT ${path}: ${res.status} ${await res.text()}`);
    return ((await res.json()) as { commit: { sha: string } }).commit.sha;
  }

  // The workflow run (the Pages deploy) triggered by a commit, if it has started.
  async workflowRun(commit: string): Promise<WorkflowRun | null> {
    const res = await this.call(`https://api.github.com/repos/${this.opts.repo}/actions/runs?head_sha=${commit}&per_page=1`);
    if (!res.ok) throw new Error(`GitHub runs for ${commit}: ${res.status} ${await res.text()}`);
    const data = (await res.json()) as { workflow_runs: WorkflowRun[] };
    const run = data.workflow_runs[0];
    return run ? { status: run.status, conclusion: run.conclusion, html_url: run.html_url } : null;
  }

  async delete(path: string, sha: string, message: string) {
    const res = await this.call(this.url(path), {
      method: "DELETE",
      body: JSON.stringify({ message, sha, branch: this.opts.branch }),
    });
    if (!res.ok) throw new Error(`GitHub DELETE ${path}: ${res.status} ${await res.text()}`);
  }
}

// UTF-8 safe base64 (btoa/atob only handle Latin-1).
export function encodeBase64(data: string | Uint8Array): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function decodeBase64(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
