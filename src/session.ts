/**
 * Agent-session client for the loot API's SIWE-style agent lane.
 *
 * Server half: apps/api/src/agent-session.ts (stateless HMAC challenge and
 * session token, EOA-only recover-and-compare) mounted as v3.agentChallenge /
 * v3.agentVerify in apps/api/src/v3/router.ts. This client treats the
 * challenge message as OPAQUE: it signs exactly the string the server issued
 * (EIP-191 personal sign via viem signMessage), so client and server can
 * never drift on message format — the format lives in ONE place, the server.
 *
 * The minted token rides the `x-loot-agent-session` header (the server
 * module's AGENT_SESSION_HEADER) on every walletProcedure call. It is cached
 * here until shortly before its expiry; any 401/UNAUTHORIZED on an authed
 * call clears the cache, re-authenticates ONCE and retries — transparent to
 * the tool. A second consecutive 401 surfaces honestly (the lane is down or
 * AGENT_SESSION_SECRET is unset server-side; retrying harder cannot fix it).
 */
import type { PrivateKeyAccount } from "viem/accounts";
import type { LootApi } from "./api";

/** Header the token rides in — apps/api/src/agent-session.ts AGENT_SESSION_HEADER. */
export const AGENT_SESSION_HEADER = "x-loot-agent-session";

/** Re-auth this long before the server-reported expiry (session TTL is 60
 *  minutes server-side; a token about to lapse mid-ceremony is a doomed one). */
const REAUTH_MARGIN_MS = 60_000;

interface ChallengeResponse {
  message: string;
  expiresAt: number;
}

interface VerifyResponse {
  token: string;
  wallet: string;
  expiresAt: number;
}

export class AgentSession {
  private cached: { token: string; expiresAt: number } | null = null;

  constructor(
    private readonly api: LootApi,
    private readonly account: PrivateKeyAccount,
    private readonly now: () => number = Date.now,
  ) {}

  /** Full challenge/verify round trip; replaces the cache. */
  private async authenticate(): Promise<string> {
    const wallet = this.account.address.toLowerCase();
    const ch = await this.api.mutate<ChallengeResponse>("v3.agentChallenge", { wallet });
    if (!ch || typeof ch.message !== "string" || ch.message.length === 0) {
      throw new Error("agentChallenge returned no message. Is AGENT_SESSION_SECRET set on the API service?");
    }
    // Sign the server's exact string — never rebuild it locally.
    const signature = await this.account.signMessage({ message: ch.message });
    const v = await this.api.mutate<VerifyResponse>("v3.agentVerify", { message: ch.message, signature });
    if (!v || typeof v.token !== "string" || v.token.length === 0) {
      throw new Error("agentVerify returned no session token");
    }
    this.cached = {
      token: v.token,
      expiresAt: typeof v.expiresAt === "number" && Number.isFinite(v.expiresAt) ? v.expiresAt : this.now(),
    };
    return v.token;
  }

  /** Cached token, refreshed transparently near/after expiry. */
  async token(): Promise<string> {
    if (this.cached && this.now() < this.cached.expiresAt - REAUTH_MARGIN_MS) {
      return this.cached.token;
    }
    return this.authenticate();
  }

  /** Authed mutation: attaches the session header; one transparent re-auth
   *  and retry on 401/UNAUTHORIZED, then honest failure. */
  async mutate<T = unknown>(path: string, input: unknown): Promise<T> {
    const first = await this.token();
    try {
      return await this.api.mutate<T>(path, input, { [AGENT_SESSION_HEADER]: first });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/HTTP 401|UNAUTHORIZED/i.test(msg)) throw e;
      this.cached = null;
      const fresh = await this.authenticate();
      return await this.api.mutate<T>(path, input, { [AGENT_SESSION_HEADER]: fresh });
    }
  }
}
