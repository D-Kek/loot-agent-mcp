import { describe, expect, it } from "vitest";
import { ChainIdGuard } from "./chain";

function fakeClient(results: Array<number | Error>) {
  let calls = 0;
  return {
    calls: () => calls,
    client: {
      async getChainId() {
        const r = results[Math.min(calls, results.length - 1)];
        calls += 1;
        if (r instanceof Error) throw r;
        return r as number;
      },
    },
  };
}

describe("ChainIdGuard", () => {
  it("verifies once and caches the ok result (no per-send RPC)", async () => {
    const f = fakeClient([46630]);
    const g = new ChainIdGuard(46630);
    await g.assertBeforeSend(f.client);
    await g.assertBeforeSend(f.client);
    await g.assertBeforeSend(f.client);
    expect(f.calls()).toBe(1);
  });

  it("a mismatched chain id refuses every send, and the refusal is sticky", async () => {
    const f = fakeClient([4663, 46630]); // even a later 'correct' answer must not unstick it
    const g = new ChainIdGuard(46630);
    await expect(g.assertBeforeSend(f.client)).rejects.toThrow(/46630/);
    await expect(g.assertBeforeSend(f.client)).rejects.toThrow();
    expect(f.calls()).toBe(1); // sticky: no re-probe after an observed mismatch
  });

  it("an unreachable RPC fails closed, then verifies on a later healthy check", async () => {
    const f = fakeClient([new Error("ECONNREFUSED"), 46630]);
    const g = new ChainIdGuard(46630);
    await expect(g.assertBeforeSend(f.client)).rejects.toThrow(/refusing/i);
    await g.assertBeforeSend(f.client); // transport healed, correct chain
    expect(f.calls()).toBe(2);
  });

  it("check() reports without throwing, for loot_status", async () => {
    const f = fakeClient([4663]);
    const g = new ChainIdGuard(46630);
    const r = await g.check(f.client);
    expect(r.ok).toBe(false);
    expect(r.expected).toBe(46630);
    expect(r.observed).toBe(4663);
  });
});
