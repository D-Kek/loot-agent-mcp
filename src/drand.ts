/**
 * drand quicknet beacon client for the keyless open flow.
 *
 * PORTED from apps/web/src/lib/game/drand.ts (itself the web mirror of
 * services/settlement-indexer/src/drand.ts) — the minimal fetch + EIP-2537
 * conversion only, constants inlined from apps/web/src/lib/v3/constants.ts
 * (DRAND_QUICKNET_GENESIS / DRAND_QUICKNET_PERIOD_SEC). Keep the three copies
 * in lockstep; the parity tests in drand.test.ts pin the encoding.
 *
 * Job: given the round `requestOpen` pinned (from the OpenRequested event),
 * fetch that round's beacon over public HTTP (several mirrors, staggered
 * race) and convert the 48-byte compressed G1 signature into the 128-byte
 * uncompressed EIP-2537 encoding `submitOpen` expects (16 zero bytes then the
 * 48-byte BE coordinate, x then y — DrandVerifierEIP2537 / LootBLS
 * verifyQuicknet, docs/RANDOMNESS.md).
 *
 * TRUST: this client is untrusted plumbing. Verification is ON-CHAIN — a bad
 * beacon reverts InvalidBeacon and costs nothing but gas. Validation here is
 * purely to fail fast on a broken mirror before spending a signature.
 */
// @noble/curves v2: subpath requires the explicit `.js` (exports map).
import { bls12_381 } from "@noble/curves/bls12-381.js";

/** apps/web/src/lib/v3/constants.ts parity (SPEC §8.2: 3s period). */
export const DRAND_QUICKNET_GENESIS = 1_692_803_367;
export const DRAND_QUICKNET_PERIOD_SEC = 3;

export const QUICKNET_CHAIN_HASH = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971";

/** Public quicknet mirrors, preference order (v1 chain-hash API). */
export const DRAND_MIRRORS: readonly string[] = [
  "https://api.drand.sh",
  "https://api2.drand.sh",
  "https://api3.drand.sh",
  "https://drand.cloudflare.com",
];

// ---- round math (mirrors LootConstantsV31.roundAtOrAfter / web drand.ts) ----

/** Round r's earliest publish time (unix sec): genesis + (r-1)*period. */
export function roundTimestamp(round: number | bigint): number {
  return DRAND_QUICKNET_GENESIS + (Number(round) - 1) * DRAND_QUICKNET_PERIOD_SEC;
}

/** ms to wait (>= 0) until `round` should be published. */
export function msUntilRound(round: number | bigint, nowMs = Date.now()): number {
  return Math.max(0, roundTimestamp(round) * 1000 - nowMs);
}

// ---- beacon response validation (pure — unit-tested) ----

export interface DrandBeacon {
  round: number;
  /** 48-byte compressed G1 signature, unprefixed lowercase hex. */
  signature: string;
}

/**
 * Validate a mirror's JSON for the expected round. Returns the typed beacon
 * or a string describing why it's unusable (never throws).
 */
export function validateBeaconResponse(json: unknown, expectedRound: number | bigint): DrandBeacon | string {
  if (typeof json !== "object" || json === null) return "not an object";
  const j = json as { round?: unknown; signature?: unknown };
  if (typeof j.round !== "number") return "missing round";
  if (BigInt(j.round) !== BigInt(expectedRound)) return `round mismatch (got ${j.round}, want ${expectedRound})`;
  if (typeof j.signature !== "string") return "missing signature";
  const sig = j.signature.replace(/^0x/, "").toLowerCase();
  if (!/^[0-9a-f]{96}$/.test(sig)) return `signature is not 48 bytes of hex (len ${sig.length})`;
  return { round: j.round, signature: sig };
}

/**
 * Compressed 48-byte G1 (drand beacon) -> uncompressed EIP-2537 128-byte hex.
 * Byte-identical mirror of the web/indexer toEip2537G1 (proven on-chain:
 * submitOpen tx 0x7e05576e…db5ade on 46630). Throws on a point not on the
 * curve — the on-chain verify would revert anyway.
 */
export function toEip2537G1(compressedHex: string): `0x${string}` {
  const clean = compressedHex.replace(/^0x/, "");
  const p = bls12_381.G1.Point.fromHex(clean).toAffine();
  const coord = (n: bigint) => n.toString(16).padStart(96, "0").padStart(128, "0");
  return `0x${coord(p.x)}${coord(p.y)}` as `0x${string}`;
}

// ---- fetch with mirror fallback ----

export interface FetchBeaconOpts {
  /** Overall deadline for the whole hunt, ms. Default 45s. */
  deadlineMs?: number;
  /** Per-mirror request timeout, ms. Default 4s. */
  requestTimeoutMs?: number;
  /** Delay between starting successive mirrors in one wave, ms. Default 800. */
  staggerMs?: number;
  /** Pause between waves while the round isn't published anywhere yet. Default 1.5s. */
  wavePauseMs?: number;
  /** Injection seam for tests. */
  fetchImpl?: typeof fetch;
  mirrors?: readonly string[];
}

async function tryMirror(
  base: string,
  round: number | bigint,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<DrandBeacon | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${base}/${QUICKNET_CHAIN_HASH}/public/${round}`, {
      signal: ctrl.signal,
    });
    if (!res.ok) return null; // 404 = not published yet; 5xx = mirror trouble
    const v = validateBeaconResponse(await res.json(), round);
    return typeof v === "string" ? null : v;
  } catch {
    return null; // network/abort — the next mirror or wave covers it
  } finally {
    clearTimeout(t);
  }
}

/**
 * Fetch the beacon for `round`, staggered-racing the mirrors in waves until
 * the overall deadline. Resolves with the first valid response; rejects only
 * when every mirror failed for the whole window.
 */
export async function fetchBeacon(round: number | bigint, opts: FetchBeaconOpts = {}): Promise<DrandBeacon> {
  const {
    deadlineMs = 45_000,
    requestTimeoutMs = 4_000,
    staggerMs = 800,
    wavePauseMs = 1_500,
    fetchImpl = fetch,
    mirrors = DRAND_MIRRORS,
  } = opts;
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const started = Date.now();

  while (Date.now() - started < deadlineMs) {
    // One wave: start mirrors staggered; first valid answer wins the wave.
    const winner = await new Promise<DrandBeacon | null>((resolve) => {
      let pending = mirrors.length;
      let done = false;
      mirrors.forEach((base, i) => {
        setTimeout(async () => {
          const b = done ? null : await tryMirror(base, round, requestTimeoutMs, fetchImpl);
          if (done) return;
          if (b) {
            done = true;
            resolve(b);
          } else if (--pending === 0) {
            resolve(null);
          }
        }, i * staggerMs);
      });
    });
    if (winner) return winner;
    await sleep(wavePauseMs);
  }
  throw new Error(
    `drand round ${round} unavailable from all mirrors after ${Math.round(deadlineMs / 1000)}s. The beacon publishes every ${DRAND_QUICKNET_PERIOD_SEC}s, retry in a moment`,
  );
}
