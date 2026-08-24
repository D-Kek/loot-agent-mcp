/**
 * Thin tRPC-over-HTTP client for the loot-api-v3 service (which mounts every
 * site namespace plus v3.* at /trpc; superjson envelope). Wire shape matches
 * the QA fleet's proven pattern (qa-scripts/_mnet-2c-server-lane.mjs):
 *   GET  {base}/trpc/{path}?input={"json":<input>}   for queries
 *   POST {base}/trpc/{path}  body {"json":<input>}   for mutations
 * and the answer rides result.data.json.
 *
 * External dep discipline (owner scale ruling): every request carries a
 * timeout; failures throw honest errors and never hang a tool call.
 */

export class LootApi {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly timeoutMs = 15_000,
  ) {}

  get base(): string {
    return this.baseUrl;
  }

  private unwrap(path: string, body: unknown): unknown {
    const j = body as { error?: { json?: { message?: string } }; result?: { data?: { json?: unknown } } };
    if (j && typeof j === "object" && j.error) {
      const message = j.error.json?.message ?? JSON.stringify(j.error).slice(0, 200);
      throw new Error(`${path} failed: ${message}`);
    }
    return j?.result?.data?.json ?? j?.result?.data;
  }

  async query<T = unknown>(path: string, input?: unknown): Promise<T> {
    const qs = input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`;
    const res = await this.fetchFn(`${this.baseUrl}/trpc/${path}${qs}`, {
      headers: { origin: "http://localhost:3000" },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`${path} failed: HTTP ${res.status}`);
    return this.unwrap(path, await res.json()) as T;
  }

  async mutate<T = unknown>(path: string, input: unknown, headers: Record<string, string> = {}): Promise<T> {
    const res = await this.fetchFn(`${this.baseUrl}/trpc/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000", ...headers },
      body: JSON.stringify({ json: input }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`${path} failed: HTTP ${res.status}`);
    return this.unwrap(path, await res.json()) as T;
  }

  async health(): Promise<boolean> {
    try {
      const res = await this.fetchFn(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(5_000) });
      return res.ok;
    } catch {
      return false;
    }
  }
}
