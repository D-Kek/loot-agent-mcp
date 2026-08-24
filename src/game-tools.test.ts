/**
 * Game tools (stage 2): loot_claim_keys, loot_open_box, loot_settle_opens,
 * loot_claim_loot, loot_claim_rails.
 *
 * Tx-shape fixtures below were generated OFFLINE with viem from the canonical
 * signatures of the PROVEN lanes (read from source, not memory):
 *   apps/web/src/lib/v3/senders.ts        claim families, ledger claim
 *   qa-scripts/_mnet-3-game.mjs           requestOpen / submitOpen open loop
 *   qa-scripts/_mnet-4c-prize-claim.mjs   rails claimPrize
 * Every broadcast is proven through the mock transport spy: exact selector,
 * exact args, the FIXED gas hints, zero eth_estimateGas, and the failure
 * direction (refusals broadcast NOTHING).
 */
import { describe, expect, it } from "vitest";
import { bls12_381 } from "@noble/curves/bls12-381.js";
import { decodeFunctionData, encodeFunctionResult, parseEther, parseTransaction } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { LEDGER_ABI, RAILS_ABI, ZERO_ADDRESS } from "./abi";
import { loadConfig } from "./config";
import { createToolContext, type ToolContextOptions } from "./context";
import { toEip2537G1 } from "./drand";
import {
  GAME_KEY_CLAIM_GAS,
  LOOT_CLAIM_GAS,
  RAILS_CLAIM_GAS,
  REQUEST_OPEN_GAS,
  SUBMIT_OPEN_GAS,
  UNIVERSAL_DRIP_GAS,
} from "./gas";
import { buildTools } from "./tools/registry";
import { evLog, mockDrandFetch, mockRpc, type EthCallTx } from "./test-helpers";

const KEY = `0x${"11".repeat(32)}` as const;
const WALLET = privateKeyToAccount(KEY).address;
const TOKEN = "0x1111111111111111111111111111111111111111" as const;
const SOURCE = `0x${"aa".repeat(32)}` as const;
const GEN_COMPRESSED = bls12_381.G1.Point.BASE.toHex(true);

/** Generated 2026-08-17 offline via viem toFunctionSelector/encodeFunctionData
 *  from the canonical signatures (see file header). */
const SEL = {
  claim: "0x1e83409a",
  claimStreakKeys: "0xcfeda8f8",
  claimTokenDrip: "0x7e393fe9",
  claimKnifeKey: "0x4eabadd5",
  claimReferralKeys: "0xe26b76ba",
  claimGraduationKey: "0x47604442",
  claimUniversalDrip: "0xd1e84ab1",
  requestOpen: "0xc5fa7de4",
  submitOpen: "0x204553f8",
  claimPrize: "0x0d1b065c",
  claimRankDrip: "0x53ebb452",
  claimSeasonPromoKeys: "0xd417e07a",
  keysOf: "0xecbe9d2c",
  playerOf: "0x9bad3fb3",
  lastUniversalDrip: "0x21df8f2f",
  unopenedBoxesOf: "0xaadc780f",
  pendingWeth: "0x414a5631",
  openRequests: "0xcd1a44db",
  nextOpenRequestId: "0xa44b7091",
  daySwept: "0xce806bc6",
} as const;
const FIXTURE_CALLDATA = {
  claim: "0x1e83409a0000000000000000000000001111111111111111111111111111111111111111",
  requestOpenEpicUniversal:
    "0xc5fa7de4000000000000000000000000111111111111111111111111111111111111111100000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000001",
} as const;

const selOf = (tx: EthCallTx) => String(tx.data).slice(0, 10);
/** i-th 32-byte calldata word as a bigint. */
const word = (tx: EthCallTx, i: number) => BigInt(`0x${String(tx.data).slice(10 + 64 * i, 10 + 64 * (i + 1))}`);
/** i-th calldata word as a lowercase address. */
const addrArg = (tx: EthCallTx, i: number) => `0x${String(tx.data).slice(10 + 64 * i + 24, 10 + 64 * (i + 1))}`.toLowerCase();

function armedCtx(rpcOpts: Parameters<typeof mockRpc>[0] = {}, extra: Partial<ToolContextOptions> = {}) {
  const rpc = mockRpc(rpcOpts);
  const config = loadConfig({ LOOT_CHAIN_ID: "46630", LOOT_AGENT_PRIVATE_KEY: KEY, LOOT_RPC: "http://mock.invalid" });
  const ctx = createToolContext(config, { transport: rpc.transport, sleep: async () => {}, ...extra });
  return { rpc, ctx };
}

function toolOf(ctx: ReturnType<typeof armedCtx>["ctx"], name: string) {
  const t = buildTools(ctx).find((x) => x.name === name);
  if (!t) throw new Error(`tool ${name} not registered`);
  return t;
}

// ---------------------------------------------------------------------------
// selector fixtures
// ---------------------------------------------------------------------------

describe("game selector + calldata parity (offline fixtures)", () => {
  it("this package's ledger/rails ABIs encode the exact bytes the proven lanes encode", async () => {
    const { encodeFunctionData, toFunctionSelector } = await import("viem");
    const checks: Array<[string, string]> = [
      [toFunctionSelector("claim(address)"), SEL.claim],
      [toFunctionSelector("claimStreakKeys(address)"), SEL.claimStreakKeys],
      [toFunctionSelector("claimTokenDrip(address)"), SEL.claimTokenDrip],
      [toFunctionSelector("claimKnifeKey(address)"), SEL.claimKnifeKey],
      [toFunctionSelector("claimReferralKeys(address)"), SEL.claimReferralKeys],
      [toFunctionSelector("claimGraduationKey(address)"), SEL.claimGraduationKey],
      [toFunctionSelector("claimUniversalDrip()"), SEL.claimUniversalDrip],
      [toFunctionSelector("requestOpen(address,uint8,bool)"), SEL.requestOpen],
      [toFunctionSelector("submitOpen(uint256,bytes)"), SEL.submitOpen],
      [toFunctionSelector("claimPrize(uint32)"), SEL.claimPrize],
      [toFunctionSelector("claimRankDrip()"), SEL.claimRankDrip],
      [toFunctionSelector("claimSeasonPromoKeys()"), SEL.claimSeasonPromoKeys],
    ];
    expect(checks.length).toBeGreaterThan(0); // zero-measurement guard
    for (const [got, want] of checks) expect(got).toBe(want);

    expect(encodeFunctionData({ abi: LEDGER_ABI, functionName: "claim", args: [TOKEN] })).toBe(FIXTURE_CALLDATA.claim);
    expect(encodeFunctionData({ abi: LEDGER_ABI, functionName: "requestOpen", args: [TOKEN, 2, true] })).toBe(
      FIXTURE_CALLDATA.requestOpenEpicUniversal,
    );
  });
});

// ---------------------------------------------------------------------------
// loot_claim_keys
// ---------------------------------------------------------------------------

describe("loot_claim_keys", () => {
  /** Player fixture: qualifying since the epoch, nothing claimed — every
   *  streak rung is due, so the streak lane still broadcasts (parity with
   *  the pre-computation behavior these tests were written against). */
  const playerFor = (over: Record<string, unknown> = {}) =>
    encodeFunctionResult({
      abi: LEDGER_ABI,
      functionName: "playerOf",
      result: {
        unopenedBoxes: 0n,
        accrualStart: 1n,
        zoneX100: 300n,
        qualifying: true,
        lastOutgoingAt: 0n,
        qualifyingSince: 1n,
        // banked 1h ago: token drip reads as a countdown unless overridden
        lastDrip4h: BigInt(Math.floor(Date.now() / 1000) - 3600),
        rareBuyDay: 0n,
        deepBuyAt: 0n,
        streakRungs: 0n,
        gradClaimed: false,
        knifeClaimed: false,
        minnowIn: false,
        dropIndex: 0n,
        minnowIndex: 0n,
        ...over,
      },
    });

  function keysDispatch(tx: EthCallTx): string {
    switch (selOf(tx)) {
      case SEL.playerOf:
        return playerFor();
      case SEL.lastUniversalDrip:
        // 0 = first claim arms the clock: claimable, broadcasts, grants 0
        return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "lastUniversalDrip", result: 0 });
      case SEL.claimUniversalDrip:
      case SEL.claimStreakKeys:
        return "0x"; // claimable
      case SEL.claimGraduationKey:
        throw new Error("execution reverted: NotGraduated");
      case SEL.claimKnifeKey:
        throw new Error("execution reverted: NotEligible");
      case SEL.claimReferralKeys:
        throw new Error("execution reverted: NothingToClaim");
      default:
        throw new Error(`unmocked ${selOf(tx)}`);
    }
  }
  /** Recent universal stamp: the 12h clock is banked, not claimable. */
  const uniBanked = () =>
    encodeFunctionResult({
      abi: LEDGER_ABI,
      functionName: "lastUniversalDrip",
      result: Math.floor(Date.now() / 1000) - 3600,
    });

  it("claims exactly the claimable families with the senders.ts fixed gas, and reports the rest honestly", async () => {
    const kg = (tier: number, count: bigint) =>
      evLog(LEDGER_ABI, "KeyGranted", { scope: ZERO_ADDRESS, wallet: WALLET, tier, count, source: SOURCE });
    const { rpc, ctx } = armedCtx({
      call: keysDispatch,
      receiptLogs: (i) => (i === 0 ? [kg(0, 1n)] : [kg(0, 1n), kg(1, 2n)]),
    });
    const out = (await toolOf(ctx, "loot_claim_keys").handler({ token: TOKEN })) as any;

    expect(out.families.length).toBe(6); // zero-measurement guard: all six reported
    const byName = Object.fromEntries(out.families.map((f: any) => [f.family, f]));
    expect(byName.universal_drip.claimable).toBe(true);
    expect(byName.universal_drip.granted).toBe(1);
    expect(byName.streak.granted).toBe(3);
    // the TIER is surfaced from the KeyGranted events (phase C finding)
    expect(byName.streak.granted_by_tier).toEqual({ common: 1, rare: 2 });
    expect(byName.token_drip.claimable).toBe(false);
    expect(byName.token_drip.reason).toMatch(/banked.*pays in about/);
    expect(byName.referral.claimable).toBe(false);
    expect(out.keys_granted).toBe(4);
    expect(out.families_claimed).toBe(2);

    // exactly two broadcasts: universal drip (120k) then streak (200k), ledger target
    expect(rpc.rawTxs.length).toBe(2);
    const drip = parseTransaction(rpc.rawTxs[0] as `0x${string}`);
    expect(drip.gas).toBe(UNIVERSAL_DRIP_GAS);
    expect(drip.to?.toLowerCase()).toBe(ctx.book.ledger.toLowerCase());
    expect(String(drip.data)).toBe(SEL.claimUniversalDrip);
    const streak = parseTransaction(rpc.rawTxs[1] as `0x${string}`);
    expect(streak.gas).toBe(GAME_KEY_CLAIM_GAS);
    const dec = decodeFunctionData({ abi: LEDGER_ABI, data: streak.data! });
    expect(dec.functionName).toBe("claimStreakKeys");
    expect((dec.args![0] as string).toLowerCase()).toBe(TOKEN.toLowerCase());
    expect(rpc.calls.filter((c) => c.method === "eth_estimateGas").length).toBe(0);
  });

  it("nothing claimable: reports all six families, broadcasts NOTHING", async () => {
    const { rpc, ctx } = armedCtx({
      call: (tx) => {
        if (selOf(tx) === SEL.playerOf) return playerFor({ qualifying: false });
        if (selOf(tx) === SEL.lastUniversalDrip) return uniBanked();
        throw new Error("execution reverted: NotEligible");
      },
    });
    const out = (await toolOf(ctx, "loot_claim_keys").handler({ token: TOKEN })) as any;
    expect(out.families.length).toBe(6);
    expect(out.families.every((f: any) => f.claimable === false)).toBe(true);
    expect(out.families_claimed).toBe(0);
    expect(rpc.rawTxs.length).toBe(0);
  });

  it("streak with no rung due: NO broadcast, the reason names the next rung and wait (real-agent QA finding)", async () => {
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    const { rpc, ctx } = armedCtx({
      call: (tx) => {
        // qualifying for 1h: no rung due (rare needs 12h); every other family cold
        if (selOf(tx) === SEL.playerOf) return playerFor({ qualifyingSince: nowSec - 3600n });
        if (selOf(tx) === SEL.lastUniversalDrip) return uniBanked();
        throw new Error("execution reverted: NotEligible");
      },
    });
    const out = (await toolOf(ctx, "loot_claim_keys").handler({ token: TOKEN })) as any;
    const streak = out.families.find((f: any) => f.family === "streak");
    expect(streak.claimable).toBe(false);
    expect(streak.reason).toMatch(/no streak rung due/i);
    expect(streak.reason).toMatch(/rare/);
    expect(rpc.rawTxs.length).toBe(0); // the zero-grant claim is never sent
  });

  it("streak rungs partially claimed: only unclaimed due rungs count, all-claimed reports honestly", async () => {
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    const { rpc, ctx } = armedCtx({
      call: (tx) => {
        // 13h held, rare (bit 1) already claimed: epic not due for 11h more
        if (selOf(tx) === SEL.playerOf) return playerFor({ qualifyingSince: nowSec - 13n * 3600n, streakRungs: 1n });
        if (selOf(tx) === SEL.lastUniversalDrip) return uniBanked();
        throw new Error("execution reverted: NotEligible");
      },
    });
    const out = (await toolOf(ctx, "loot_claim_keys").handler({ token: TOKEN })) as any;
    const streak = out.families.find((f: any) => f.family === "streak");
    expect(streak.claimable).toBe(false);
    expect(streak.reason).toMatch(/epic/);
    expect(rpc.rawTxs.length).toBe(0);
  });

  it("raw revert data hex from the RPC decodes to a glossed name, never 'unknown reason' (real-agent QA finding)", async () => {
    const { ctx } = armedCtx({
      call: (tx) => {
        if (selOf(tx) === SEL.playerOf) return playerFor({ qualifying: false });
        if (selOf(tx) === SEL.lastUniversalDrip) return uniBanked();
        // the shape a real RPC raises through viem's raw call: revert data
        // hex in the error chain, no name in the message
        const err = new Error("execution reverted") as Error & { data: string };
        err.data = "0xf8eb54de"; // NotEligible()
        throw err;
      },
    });
    const out = (await toolOf(ctx, "loot_claim_keys").handler({ token: TOKEN })) as any;
    // knife still simulates via eth_call: it exercises the raw-hex decode path
    const knife = out.families.find((f: any) => f.family === "knife");
    expect(knife.claimable).toBe(false);
    expect(knife.reason).toMatch(/NotEligible: nothing to pay/);
    expect(knife.reason).not.toMatch(/unknown reason/i);
  });
});

// ---------------------------------------------------------------------------
// loot_claim_loot
// ---------------------------------------------------------------------------

describe("loot_claim_loot", () => {
  it("claims the pot share: fixed 800k gas (qa-scripts reference), amount from the Claimed event", async () => {
    const { rpc, ctx } = armedCtx({
      call: (tx) => {
        if (selOf(tx) === SEL.pendingWeth)
          return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "pendingWeth", result: 5500n });
        throw new Error(`unmocked ${selOf(tx)}`);
      },
      receiptLogs: () => [evLog(LEDGER_ABI, "Claimed", { token: TOKEN, wallet: WALLET, amount: 5500n })],
    });
    const out = (await toolOf(ctx, "loot_claim_loot").handler({ token: TOKEN })) as any;
    expect(out.claimed_wei).toBe("5500");
    expect(rpc.rawTxs.length).toBe(1);
    const tx = parseTransaction(rpc.rawTxs[0] as `0x${string}`);
    expect(tx.gas).toBe(LOOT_CLAIM_GAS);
    expect(tx.to?.toLowerCase()).toBe(ctx.book.ledger.toLowerCase());
    expect(String(tx.data)).toBe(FIXTURE_CALLDATA.claim);
  });

  it("pendingWeth 0: a NORMAL nothing_to_claim result, broadcasts nothing (phase C real-agent finding)", async () => {
    const { rpc, ctx } = armedCtx({
      call: (tx) => {
        if (selOf(tx) === SEL.pendingWeth)
          return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "pendingWeth", result: 0n });
        throw new Error(`unmocked ${selOf(tx)}`);
      },
    });
    const out = (await toolOf(ctx, "loot_claim_loot").handler({ token: TOKEN })) as any;
    expect(out.status).toBe("nothing_to_claim");
    expect(out.claimed_wei).toBe("0");
    expect(out.note).toMatch(/pot fills/);
    expect(rpc.rawTxs.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// loot_open_box: the full request -> beacon -> submit loop
// ---------------------------------------------------------------------------

describe("loot_open_box", () => {
  const ID = 7n;
  const ROUND = 1n; // round 1 published at genesis 2023: no wait in tests
  const SEED = `0x${"cc".repeat(32)}` as const;

  function openDispatch(tokenKeys: [bigint, bigint, bigint, bigint], universalKeys: [bigint, bigint, bigint, bigint]) {
    return (tx: EthCallTx): string => {
      switch (selOf(tx)) {
        case SEL.keysOf: {
          const scope = addrArg(tx, 0);
          const result = scope === TOKEN.toLowerCase() ? tokenKeys : universalKeys;
          return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "keysOf", result });
        }
        case SEL.unopenedBoxesOf:
          return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "unopenedBoxesOf", result: 50n });
        case SEL.requestOpen:
          return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "requestOpen", result: ID });
        case SEL.submitOpen:
          return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "submitOpen", result: [73n, parseEther("73")] });
        default:
          throw new Error(`unmocked ${selOf(tx)}`);
      }
    };
  }

  const openLogs = (i: number) =>
    i === 0
      ? [
          evLog(LEDGER_ABI, "OpenRequested", {
            id: ID,
            token: TOKEN,
            wallet: WALLET,
            tier: 0,
            boxes: 5n,
            round: ROUND,
          }),
        ]
      : [
          evLog(LEDGER_ABI, "OpenSettled", {
            id: ID,
            seed: SEED,
            // 4 common x1 + 1 rare x69 = 73 (the deployed #34 table; the
            // parser refuses inconsistent counts/units)
            lootUnits: 73n,
            lootMinted: parseEther("73"),
            mythicCount: 0n,
            legendaryCount: 0n,
            epicCount: 0n,
            rareCount: 1n,
            commonCount: 4n,
          }),
        ];

  it("token key present: requestOpen(useUniversalKey=false) 1.5M gas, beacon converted via toEip2537G1, submitOpen 2M gas, counts verified", async () => {
    const drand = mockDrandFetch({ round: Number(ROUND), signature: GEN_COMPRESSED });
    const { rpc, ctx } = armedCtx(
      { call: openDispatch([2n, 0n, 0n, 0n], [0n, 0n, 0n, 0n]), receiptLogs: openLogs },
      { drand: { fetchImpl: drand.fetchFn, staggerMs: 0, wavePauseMs: 1, deadlineMs: 2_000 } },
    );
    const out = (await toolOf(ctx, "loot_open_box").handler({ token: TOKEN, tier: "common" })) as any;

    expect(rpc.rawTxs.length).toBe(2);
    const req = parseTransaction(rpc.rawTxs[0] as `0x${string}`);
    expect(req.gas).toBe(REQUEST_OPEN_GAS);
    expect(req.to?.toLowerCase()).toBe(ctx.book.ledger.toLowerCase());
    const reqDec = decodeFunctionData({ abi: LEDGER_ABI, data: req.data! });
    expect(reqDec.functionName).toBe("requestOpen");
    expect((reqDec.args![0] as string).toLowerCase()).toBe(TOKEN.toLowerCase());
    expect(reqDec.args![1]).toBe(0); // common
    expect(reqDec.args![2]).toBe(false); // token key spends first

    const sub = parseTransaction(rpc.rawTxs[1] as `0x${string}`);
    expect(sub.gas).toBe(SUBMIT_OPEN_GAS);
    const subDec = decodeFunctionData({ abi: LEDGER_ABI, data: sub.data! });
    expect(subDec.functionName).toBe("submitOpen");
    expect(subDec.args![0]).toBe(ID);
    // the wire carries EXACTLY the EIP-2537 conversion of the mirror beacon
    expect(subDec.args![1]).toBe(toEip2537G1(GEN_COMPRESSED));

    expect(out.id).toBe("7");
    expect(out.boxes_opened).toBe("5");
    expect(out.round).toBe("1");
    expect(out.used_universal_key).toBe(false);
    expect(out.counts).toEqual({ common: 4, rare: 1, epic: 0, legendary: 0, mythic: 0 });
    expect(out.loot_minted_wei).toBe(parseEther("73").toString());
    expect(drand.seen.length).toBeGreaterThan(0); // zero-measurement guard
    expect(rpc.calls.filter((c) => c.method === "eth_estimateGas").length).toBe(0);
  });

  it("failure direction: counts x multiplier disagreeing with the event lootUnits REFUSES the breakdown", async () => {
    const drand = mockDrandFetch({ round: Number(ROUND), signature: GEN_COMPRESSED });
    const badLogs = (i: number) =>
      i === 0
        ? [evLog(LEDGER_ABI, "OpenRequested", { id: ID, token: TOKEN, wallet: WALLET, tier: 0, boxes: 5n, round: ROUND })]
        : [
            evLog(LEDGER_ABI, "OpenSettled", {
              id: ID,
              seed: SEED,
              // counts sum to 5 (passes the boxes check) but 4x1 + 1x69 = 73,
              // not 9: the second openFlow.ts consistency check must refuse.
              lootUnits: 9n,
              lootMinted: parseEther("9"),
              mythicCount: 0n,
              legendaryCount: 0n,
              epicCount: 0n,
              rareCount: 1n,
              commonCount: 4n,
            }),
          ];
    const { ctx } = armedCtx(
      { call: openDispatch([2n, 0n, 0n, 0n], [0n, 0n, 0n, 0n]), receiptLogs: badLogs },
      { drand: { fetchImpl: drand.fetchFn, staggerMs: 0, wavePauseMs: 1, deadlineMs: 2_000 } },
    );
    await expect(toolOf(ctx, "loot_open_box").handler({ token: TOKEN, tier: "common" })).rejects.toThrow(
      /counts x multiplier|loot units/i,
    );
  });

  it("no token key but a universal key: spends the universal (useUniversalKey=true)", async () => {
    const drand = mockDrandFetch({ round: Number(ROUND), signature: GEN_COMPRESSED });
    const { rpc, ctx } = armedCtx(
      { call: openDispatch([0n, 0n, 0n, 0n], [1n, 0n, 0n, 0n]), receiptLogs: openLogs },
      { drand: { fetchImpl: drand.fetchFn, staggerMs: 0, wavePauseMs: 1, deadlineMs: 2_000 } },
    );
    await toolOf(ctx, "loot_open_box").handler({ token: TOKEN, tier: "common" });
    const reqDec = decodeFunctionData({ abi: LEDGER_ABI, data: parseTransaction(rpc.rawTxs[0] as `0x${string}`).data! });
    expect(reqDec.args![2]).toBe(true);
  });

  it("no key of the tier anywhere: refuses BEFORE any broadcast", async () => {
    const { rpc, ctx } = armedCtx({ call: openDispatch([0n, 0n, 0n, 0n], [0n, 0n, 0n, 0n]) });
    await expect(toolOf(ctx, "loot_open_box").handler({ token: TOKEN, tier: "rare" })).rejects.toThrow(/no rare key/i);
    expect(rpc.rawTxs.length).toBe(0);
  });

  it("beacon unavailable after the request: the error names the spent request id and points at loot_settle_opens", async () => {
    const dead = (async () => ({ ok: false, status: 404, json: async () => ({}) })) as unknown as typeof fetch;
    const { rpc, ctx } = armedCtx(
      { call: openDispatch([2n, 0n, 0n, 0n], [0n, 0n, 0n, 0n]), receiptLogs: openLogs },
      { drand: { fetchImpl: dead, staggerMs: 0, wavePauseMs: 1, deadlineMs: 60, requestTimeoutMs: 20 } },
    );
    await expect(toolOf(ctx, "loot_open_box").handler({ token: TOKEN })).rejects.toThrow(/loot_settle_opens/);
    expect(rpc.rawTxs.length).toBe(1); // the request went out; the submit never did
  });
});

// ---------------------------------------------------------------------------
// loot_settle_opens
// ---------------------------------------------------------------------------

describe("loot_settle_opens", () => {
  const FUTURE_ROUND = BigInt(Math.floor((Date.now() / 1000 - 1_692_803_367) / 3) + 2_000);

  function settleDispatch(tx: EthCallTx): string {
    switch (selOf(tx)) {
      case SEL.nextOpenRequestId:
        return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "nextOpenRequestId", result: 4n });
      case SEL.openRequests: {
        const id = word(tx, 0);
        if (id === 1n)
          return encodeFunctionResult({
            abi: LEDGER_ABI,
            functionName: "openRequests",
            result: [WALLET, TOKEN, 1n, 5n, true, 10n ** 15n],
          });
        if (id === 2n)
          return encodeFunctionResult({
            abi: LEDGER_ABI,
            functionName: "openRequests",
            result: [WALLET, TOKEN, 1n, 5n, false, 10n ** 15n],
          });
        if (id === 3n)
          return encodeFunctionResult({
            abi: LEDGER_ABI,
            functionName: "openRequests",
            result: [WALLET, TOKEN, FUTURE_ROUND, 2n, false, 10n ** 15n],
          });
        return encodeFunctionResult({
          abi: LEDGER_ABI,
          functionName: "openRequests",
          result: [ZERO_ADDRESS, ZERO_ADDRESS, 0n, 0n, false, 0n],
        });
      }
      case SEL.submitOpen:
        return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "submitOpen", result: [5n, parseEther("5")] });
      default:
        throw new Error(`unmocked ${selOf(tx)}`);
    }
  }

  const settledLog = () => [
    evLog(LEDGER_ABI, "OpenSettled", {
      id: 2n,
      seed: `0x${"dd".repeat(32)}`,
      lootUnits: 5n,
      lootMinted: parseEther("5"),
      mythicCount: 0n,
      legendaryCount: 0n,
      epicCount: 0n,
      rareCount: 0n,
      commonCount: 5n,
    }),
  ];

  it("scans the request book, settles only the pending past-round id, skips future and settled ones", async () => {
    const drand = mockDrandFetch({ round: 1, signature: GEN_COMPRESSED });
    const { rpc, ctx } = armedCtx(
      { call: settleDispatch, receiptLogs: settledLog },
      { drand: { fetchImpl: drand.fetchFn, staggerMs: 0, wavePauseMs: 1, deadlineMs: 2_000 } },
    );
    const out = (await toolOf(ctx, "loot_settle_opens").handler({})) as any;

    expect(out.scanned).toBe(3); // zero-measurement guard: ids 1..3 read
    expect(out.settled.length).toBe(1);
    expect(out.settled[0].id).toBe("2");
    expect(out.settled[0].loot_minted_wei).toBe(parseEther("5").toString());
    expect(out.skipped.length).toBe(1);
    expect(out.skipped[0].id).toBe("3");
    expect(out.skipped[0].reason).toMatch(/round/i);

    expect(rpc.rawTxs.length).toBe(1);
    const sub = parseTransaction(rpc.rawTxs[0] as `0x${string}`);
    expect(sub.gas).toBe(SUBMIT_OPEN_GAS);
    const dec = decodeFunctionData({ abi: LEDGER_ABI, data: sub.data! });
    expect(dec.functionName).toBe("submitOpen");
    expect(dec.args![0]).toBe(2n);
    expect(dec.args![1]).toBe(toEip2537G1(GEN_COMPRESSED));
  });

  it("explicit ids: settles exactly those", async () => {
    const drand = mockDrandFetch({ round: 1, signature: GEN_COMPRESSED });
    const { rpc, ctx } = armedCtx(
      { call: settleDispatch, receiptLogs: settledLog },
      { drand: { fetchImpl: drand.fetchFn, staggerMs: 0, wavePauseMs: 1, deadlineMs: 2_000 } },
    );
    const out = (await toolOf(ctx, "loot_settle_opens").handler({ ids: [2] })) as any;
    expect(out.scanned).toBe(1);
    expect(out.settled.length).toBe(1);
    expect(rpc.rawTxs.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// loot_claim_rails
// ---------------------------------------------------------------------------

describe("loot_claim_rails", () => {
  const NOW = Date.now();
  const TODAY = Math.floor(NOW / 86_400_000);

  function railsDispatch(tx: EthCallTx): string {
    switch (selOf(tx)) {
      case SEL.daySwept: {
        const day = Number(word(tx, 0));
        return encodeFunctionResult({ abi: RAILS_ABI, functionName: "daySwept", result: day === TODAY - 3 });
      }
      case SEL.claimPrize: {
        const day = Number(word(tx, 0));
        if (day === TODAY - 1)
          return encodeFunctionResult({ abi: RAILS_ABI, functionName: "claimPrize", result: 1000n });
        if (day === TODAY - 2) throw new Error("execution reverted: AlreadyClaimed");
        throw new Error("execution reverted: NotOnBoard");
      }
      case SEL.claimRankDrip:
        return "0x";
      case SEL.claimSeasonPromoKeys:
        throw new Error("execution reverted: NothingToClaim");
      default:
        throw new Error(`unmocked ${selOf(tx)}`);
    }
  }

  it("claims the one claimable closed day (400k gas) + the rank drip; honest per-day reasons for the rest", async () => {
    const { rpc, ctx } = armedCtx(
      {
        call: railsDispatch,
        receiptLogs: (i) =>
          i === 0
            ? [evLog(RAILS_ABI, "PrizeClaimed", { day: TODAY - 1, rank: 3n, wallet: WALLET, amount: 1000n })]
            : [
                evLog(LEDGER_ABI, "KeyGranted", { scope: ZERO_ADDRESS, wallet: WALLET, tier: 0, count: 1n, source: SOURCE }),
                evLog(LEDGER_ABI, "KeyGranted", { scope: ZERO_ADDRESS, wallet: WALLET, tier: 1, count: 1n, source: SOURCE }),
              ],
      },
      { now: () => NOW },
    );
    const out = (await toolOf(ctx, "loot_claim_rails").handler({})) as any;

    expect(out.days_scanned).toBe(5); // zero-measurement guard
    expect(out.prizes.length).toBe(5);
    const byDay = Object.fromEntries(out.prizes.map((p: any) => [p.day, p]));
    expect(byDay[TODAY - 1].status).toBe("claimed");
    expect(byDay[TODAY - 1].amount_wei).toBe("1000");
    expect(byDay[TODAY - 1].rank).toBe("3");
    expect(byDay[TODAY - 2].status).toBe("not_claimable");
    expect(byDay[TODAY - 2].reason).toMatch(/AlreadyClaimed/);
    expect(byDay[TODAY - 3].status).toBe("swept");
    expect(byDay[TODAY - 4].status).toBe("not_claimable");
    expect(out.total_prize_wei).toBe("1000");
    expect(out.rank_drip.claimed).toBe(true);
    expect(out.rank_drip.granted).toBe(2);
    expect(out.season_promo.claimed).toBe(false);
    expect(out.season_promo.reason).toMatch(/NothingToClaim/);

    expect(rpc.rawTxs.length).toBe(2);
    const prize = parseTransaction(rpc.rawTxs[0] as `0x${string}`);
    expect(prize.gas).toBe(RAILS_CLAIM_GAS);
    expect(prize.to?.toLowerCase()).toBe(ctx.book.rails.toLowerCase());
    const dec = decodeFunctionData({ abi: RAILS_ABI, data: prize.data! });
    expect(dec.functionName).toBe("claimPrize");
    expect(dec.args![0]).toBe(TODAY - 1);
    const drip = parseTransaction(rpc.rawTxs[1] as `0x${string}`);
    expect(drip.gas).toBe(RAILS_CLAIM_GAS);
    expect(String(drip.data)).toBe(SEL.claimRankDrip);
    expect(rpc.calls.filter((c) => c.method === "eth_estimateGas").length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// failure direction: read-only and wrong-chain refuse EVERY game write
// ---------------------------------------------------------------------------

describe("game tools failure direction", () => {
  const GAME_WRITE_TOOLS: Array<[string, Record<string, unknown>]> = [
    ["loot_claim_keys", { token: TOKEN }],
    ["loot_open_box", { token: TOKEN }],
    ["loot_settle_opens", {}],
    ["loot_claim_loot", { token: TOKEN }],
    ["loot_claim_rails", {}],
  ];

  it("read-only mode (no key): every game tool refuses, zero broadcasts", async () => {
    const rpc = mockRpc();
    const config = loadConfig({ LOOT_CHAIN_ID: "46630", LOOT_RPC: "http://mock.invalid" });
    const ctx = createToolContext(config, { transport: rpc.transport });
    expect(GAME_WRITE_TOOLS.length).toBe(5); // zero-measurement guard
    for (const [name, input] of GAME_WRITE_TOOLS) {
      await expect(toolOf(ctx, name).handler(input), name).rejects.toThrow(/read-only/i);
    }
    expect(rpc.rawTxs.length).toBe(0);
  });

  it("RPC on the wrong chain: every game tool refuses, zero broadcasts", async () => {
    const { rpc, ctx } = armedCtx({ chainIdHex: "0x1237" }); // 4663 while configured 46630
    for (const [name, input] of GAME_WRITE_TOOLS) {
      await expect(toolOf(ctx, name).handler(input), name).rejects.toThrow(/refusing to send/i);
    }
    expect(rpc.rawTxs.length).toBe(0);
  });
});
