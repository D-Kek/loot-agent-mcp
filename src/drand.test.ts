/**
 * Parity + failure-direction tests for the ported drand quicknet client
 * (src/drand.ts, ported from apps/web/src/lib/game/drand.ts). The EIP-2537
 * conversion is pinned against @noble/curves' own G1 generator: the fixture
 * is computed from the SAME library the implementation converts with, so a
 * drifted pad/coordinate order fails loudly.
 */
import { describe, expect, it } from "vitest";
import { bls12_381 } from "@noble/curves/bls12-381.js";
import {
  DRAND_MIRRORS,
  DRAND_QUICKNET_GENESIS,
  DRAND_QUICKNET_PERIOD_SEC,
  QUICKNET_CHAIN_HASH,
  fetchBeacon,
  msUntilRound,
  roundTimestamp,
  toEip2537G1,
  validateBeaconResponse,
} from "./drand";

// The G1 generator: a guaranteed-valid compressed point for conversion tests.
const GEN = bls12_381.G1.Point.BASE;
const GEN_COMPRESSED = GEN.toHex(true); // 48 bytes, 96 hex chars

describe("quicknet constants (web drand.ts parity)", () => {
  it("chain hash, genesis and period match the deployed round math", () => {
    expect(QUICKNET_CHAIN_HASH).toBe("52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971");
    expect(DRAND_QUICKNET_GENESIS).toBe(1_692_803_367);
    expect(DRAND_QUICKNET_PERIOD_SEC).toBe(3);
    expect(DRAND_MIRRORS.length).toBeGreaterThan(0); // zero-measurement guard
    expect(DRAND_MIRRORS).toContain("https://api.drand.sh");
  });
});

describe("round math", () => {
  it("round 1 publishes at genesis; each later round is one period after", () => {
    expect(roundTimestamp(1)).toBe(DRAND_QUICKNET_GENESIS);
    expect(roundTimestamp(2)).toBe(DRAND_QUICKNET_GENESIS + DRAND_QUICKNET_PERIOD_SEC);
    expect(roundTimestamp(1001n)).toBe(DRAND_QUICKNET_GENESIS + 1000 * DRAND_QUICKNET_PERIOD_SEC);
  });

  it("msUntilRound: zero for a past round, exact ms for a future one", () => {
    const nowMs = roundTimestamp(100) * 1000;
    expect(msUntilRound(99, nowMs)).toBe(0);
    expect(msUntilRound(100, nowMs)).toBe(0);
    expect(msUntilRound(101, nowMs)).toBe(DRAND_QUICKNET_PERIOD_SEC * 1000);
    expect(msUntilRound(110n, nowMs)).toBe(10 * DRAND_QUICKNET_PERIOD_SEC * 1000);
  });
});

describe("validateBeaconResponse (failure direction)", () => {
  const good = { round: 42, signature: GEN_COMPRESSED };

  it("accepts a valid beacon, 0x prefix tolerated, and normalizes the hex", () => {
    const v = validateBeaconResponse(good, 42);
    expect(typeof v).not.toBe("string");
    expect((v as { signature: string }).signature).toBe(GEN_COMPRESSED.toLowerCase());
    const prefixed = validateBeaconResponse({ round: 42, signature: `0x${GEN_COMPRESSED}` }, 42n);
    expect(typeof prefixed).not.toBe("string");
  });

  it("rejects round mismatch, missing fields, and short signatures with reasons", () => {
    expect(validateBeaconResponse(good, 43)).toMatch(/round mismatch/);
    expect(validateBeaconResponse(null, 42)).toMatch(/not an object/);
    expect(validateBeaconResponse({ signature: GEN_COMPRESSED }, 42)).toMatch(/round/);
    expect(validateBeaconResponse({ round: 42 }, 42)).toMatch(/signature/);
    expect(validateBeaconResponse({ round: 42, signature: "abcd" }, 42)).toMatch(/48 bytes/);
  });
});

describe("toEip2537G1 (chain-proven encoding)", () => {
  it("converts the compressed generator to 16-zero-byte-padded x then y, 128 bytes total", () => {
    const out = toEip2537G1(GEN_COMPRESSED);
    expect(out).toMatch(/^0x[0-9a-f]{256}$/);
    const affine = GEN.toAffine();
    const coord = (n: bigint) => n.toString(16).padStart(96, "0").padStart(128, "0");
    expect(out).toBe(`0x${coord(affine.x)}${coord(affine.y)}`);
    // each 64-byte coordinate leads with exactly 16 zero bytes (EIP-2537)
    expect(out.slice(2, 34)).toBe("0".repeat(32));
    expect(out.slice(130, 162)).toBe("0".repeat(32));
  });

  it("accepts an 0x prefix and produces the same bytes", () => {
    expect(toEip2537G1(`0x${GEN_COMPRESSED}`)).toBe(toEip2537G1(GEN_COMPRESSED));
  });

  it("throws on bytes that are not a curve point (on-chain verify would revert anyway)", () => {
    expect(() => toEip2537G1("11".repeat(48))).toThrow();
  });
});

describe("fetchBeacon (mirror fallback, failure direction)", () => {
  const beacon = { round: 42, signature: GEN_COMPRESSED.toLowerCase() };

  it("falls through a dead mirror to the next and returns the validated beacon", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      seen.push(u);
      if (u.startsWith("https://dead.invalid")) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => beacon };
    }) as unknown as typeof fetch;

    const got = await fetchBeacon(42, {
      mirrors: ["https://dead.invalid", "https://alive.invalid"],
      fetchImpl,
      staggerMs: 0,
      requestTimeoutMs: 100,
      deadlineMs: 2_000,
      wavePauseMs: 1,
    });
    expect(got.round).toBe(42);
    expect(got.signature).toBe(beacon.signature);
    expect(seen.length).toBeGreaterThan(0); // zero-measurement guard
    expect(seen[0]).toBe(`https://dead.invalid/${QUICKNET_CHAIN_HASH}/public/42`);
  });

  it("every mirror dead for the whole window: throws an honest deadline error", async () => {
    const fetchImpl = (async () => {
      throw new Error("boom");
    }) as unknown as typeof fetch;
    await expect(
      fetchBeacon(42, {
        mirrors: ["https://a.invalid", "https://b.invalid"],
        fetchImpl,
        staggerMs: 0,
        requestTimeoutMs: 20,
        deadlineMs: 80,
        wavePauseMs: 5,
      }),
    ).rejects.toThrow(/unavailable/);
  });
});
