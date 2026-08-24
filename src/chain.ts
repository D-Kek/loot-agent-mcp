/**
 * Viem chain definition + the chain-id guard.
 *
 * The guard is the hard rail between this process and a wrong-chain
 * broadcast: eth_chainId must equal LOOT_CHAIN_ID before ANY transaction
 * leaves. Verified once and cached on success (no per-send round trip); an
 * observed mismatch is STICKY, because an endpoint that answered with the
 * wrong chain once is misconfigured and no later answer makes it trustworthy.
 * An unreachable RPC fails closed and re-probes on the next send attempt.
 */
import type { Chain } from "viem";
import type { LootChainId } from "./config";

export function lootChain(chainId: LootChainId, rpcUrl: string): Chain {
  return {
    id: chainId,
    name: chainId === 4663 ? "Robinhood Chain" : "Robinhood Chain Testnet",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  };
}

export interface ChainIdReader {
  getChainId(): Promise<number>;
}

export interface ChainCheckResult {
  ok: boolean;
  expected: number;
  observed: number | null;
  error?: string;
}

export class ChainIdGuard {
  private state: "unverified" | "ok" | "mismatch" = "unverified";
  private observed: number | null = null;

  constructor(readonly expected: number) {}

  /** Non-throwing probe (loot_status uses it). Caches ok; mismatch is sticky. */
  async check(client: ChainIdReader): Promise<ChainCheckResult> {
    if (this.state === "ok") return { ok: true, expected: this.expected, observed: this.observed };
    if (this.state === "mismatch") {
      return {
        ok: false,
        expected: this.expected,
        observed: this.observed,
        error: `RPC reports chain ${this.observed}, configured for ${this.expected}`,
      };
    }
    try {
      const id = await client.getChainId();
      this.observed = id;
      this.state = id === this.expected ? "ok" : "mismatch";
      return this.check(client);
    } catch (e) {
      return {
        ok: false,
        expected: this.expected,
        observed: null,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /** The pre-send rail: resolves only when the RPC verifiably serves the
   *  configured chain. Everything else throws and nothing is broadcast. */
  async assertBeforeSend(client: ChainIdReader): Promise<void> {
    const r = await this.check(client);
    if (r.ok) return;
    const detail =
      r.observed !== null
        ? `the RPC reports chain ${r.observed}`
        : `the RPC could not be verified (${r.error ?? "unreachable"})`;
    throw new Error(`chain id guard: configured for ${this.expected} but ${detail}; refusing to send`);
  }
}
