/**
 * Game tools: key claims, the open ceremony, permissionless settlement, the
 * loot pot claim and the rails claims.
 *
 * Tx shapes are re-derived from the PROVEN lanes (read from source):
 *   - apps/web/src/lib/v3/senders.ts      key-claim family (fixed 200k gas),
 *     claimUniversalDrip (120k), ledger claim; granted counts always come
 *     from the receipt's KeyGranted/Claimed events, never optimistic math.
 *   - apps/web/src/lib/game/openFlow.ts   requestOpen -> OpenRequested ->
 *     beacon -> submitOpen -> OpenSettled parsing + the counts parity check.
 *   - qa-scripts/_mnet-3-game.mjs         the live-proven raw-key open loop
 *     and its gas hints (requestOpen 1.5M, submitOpen 2M, claim 800k).
 *   - qa-scripts/_mnet-4c-prize-claim.mjs rails claimPrize (400k) and
 *     apps/web/src/lib/v3/ranking-rewards.ts (simulate-first claim law).
 *
 * v4 note: the v3-era cashback lane is DEAD on the deployed TraderRailsV4
 * (lane 0 comment in the contract source); the rails claims are the daily
 * prize board plus the rank drip and season promo key grants.
 */
import { encodeFunctionData, formatEther, parseEventLogs } from "viem";
import { z } from "zod";
import { LEDGER_ABI, RAILS_ABI, ZERO_ADDRESS } from "../abi";
import type { ToolContext } from "../context";
import { fetchBeacon, msUntilRound, toEip2537G1 } from "../drand";
import {
  GAME_KEY_CLAIM_GAS,
  LOOT_CLAIM_GAS,
  RAILS_CLAIM_GAS,
  REQUEST_OPEN_GAS,
  SUBMIT_OPEN_GAS,
  UNIVERSAL_DRIP_GAS,
} from "../gas";
import { reasonOf, shortError } from "./errors";
import { addressInput, assertAddress } from "./reads";
import { requireArmed, sendAndConfirm } from "./send";
import { streakStatus, tokenDripStatus, universalDripStatus, type StreakPlayer } from "./streak";
import type { ToolDef } from "./types";

const TIER_INDEX = { common: 0, rare: 1, epic: 2, legendary: 3 } as const;
type TierName = keyof typeof TIER_INDEX;

/** Contract key-claim families and their fixed gas (senders.ts lockstep). */
const KEY_FAMILIES: ReadonlyArray<{
  family: string;
  fn: "claimUniversalDrip" | "claimStreakKeys" | "claimTokenDrip" | "claimGraduationKey" | "claimKnifeKey" | "claimReferralKeys";
  tokenArg: boolean;
  gas: bigint;
}> = [
  { family: "universal_drip", fn: "claimUniversalDrip", tokenArg: false, gas: UNIVERSAL_DRIP_GAS },
  { family: "streak", fn: "claimStreakKeys", tokenArg: true, gas: GAME_KEY_CLAIM_GAS },
  { family: "token_drip", fn: "claimTokenDrip", tokenArg: true, gas: GAME_KEY_CLAIM_GAS },
  { family: "graduation", fn: "claimGraduationKey", tokenArg: true, gas: GAME_KEY_CLAIM_GAS },
  { family: "knife", fn: "claimKnifeKey", tokenArg: true, gas: GAME_KEY_CLAIM_GAS },
  { family: "referral", fn: "claimReferralKeys", tokenArg: true, gas: GAME_KEY_CLAIM_GAS },
];

// revert naming + zero-state glosses live in ./errors (shared with reads.ts)

/** Sum the receipt's KeyGranted counts for `wallet` (senders.ts law: the
 *  granted count comes from events, never optimistic math). Reports the TIER
 *  breakdown too: the streak's 12h rung pays a RARE, and agents could only
 *  infer that by diffing wallet_status (real-agent QA finding, phase C). */
const KEY_TIER_NAMES = ["common", "rare", "epic", "legendary"] as const;

function grantedIn(
  logs: Parameters<typeof parseEventLogs>[0]["logs"],
  wallet: `0x${string}`,
): { granted: number; byTier: Record<string, number> } {
  let granted = 0;
  const byTier: Record<string, number> = {};
  for (const ev of parseEventLogs({ abi: LEDGER_ABI, eventName: "KeyGranted", logs })) {
    const a = ev.args as { wallet: string; tier: number; count: bigint };
    if (a.wallet.toLowerCase() !== wallet.toLowerCase()) continue;
    const n = Number(a.count);
    granted += n;
    const tier = KEY_TIER_NAMES[a.tier] ?? `tier_${a.tier}`;
    byTier[tier] = (byTier[tier] ?? 0) + n;
  }
  return { granted, byTier };
}

interface TierCounts {
  common: number;
  rare: number;
  epic: number;
  legendary: number;
  mythic: number;
}

/** The deployed #34 loot-unit multipliers (apps/web/src/lib/game/openFlow.ts
 *  CHAIN_MULT, sourced there from lib/v3/constants.ts RARITY; mirrors
 *  LootOpenSamplerV31.lootUnitsFor). */
const CHAIN_MULT = { common: 1, rare: 69, epic: 1_007, legendary: 4_663, mythic: 46_630 } as const;

function lootUnitsFor(counts: TierCounts): number {
  return (
    counts.common * CHAIN_MULT.common +
    counts.rare * CHAIN_MULT.rare +
    counts.epic * CHAIN_MULT.epic +
    counts.legendary * CHAIN_MULT.legendary +
    counts.mythic * CHAIN_MULT.mythic
  );
}

/**
 * Parse + verify the OpenSettled event (openFlow.ts parseOpenSettled parity,
 * BOTH consistency checks): the tier counts must sum to the boxes the request
 * spent, AND counts x multiplier must equal the event's lootUnits, or we are
 * decoding the wrong contract and refuse to report a wrong breakdown.
 */
function parseSettled(
  logs: Parameters<typeof parseEventLogs>[0]["logs"],
  id: bigint,
  boxes: bigint,
): { counts: TierCounts; lootUnits: bigint; lootMinted: bigint; seed: `0x${string}` } {
  const ev = parseEventLogs({ abi: LEDGER_ABI, eventName: "OpenSettled", logs }).find((e) => (e.args as { id: bigint }).id === id);
  if (!ev) throw new Error(`submitOpen mined but no OpenSettled event for request ${id}. Wrong contract?`);
  const a = ev.args as {
    seed: `0x${string}`;
    lootUnits: bigint;
    lootMinted: bigint;
    mythicCount: bigint;
    legendaryCount: bigint;
    epicCount: bigint;
    rareCount: bigint;
    commonCount: bigint;
  };
  const counts: TierCounts = {
    common: Number(a.commonCount),
    rare: Number(a.rareCount),
    epic: Number(a.epicCount),
    legendary: Number(a.legendaryCount),
    mythic: Number(a.mythicCount),
  };
  const sum = counts.common + counts.rare + counts.epic + counts.legendary + counts.mythic;
  if (BigInt(sum) !== boxes) {
    throw new Error(`open parse mismatch: tier counts sum ${sum}, requested boxes ${boxes}. Refusing to report a wrong breakdown.`);
  }
  if (BigInt(lootUnitsFor(counts)) !== a.lootUnits) {
    throw new Error(
      `open parse mismatch: counts x multiplier gives ${lootUnitsFor(counts)} loot units, the chain says ${a.lootUnits}. Refusing to report a wrong breakdown.`,
    );
  }
  return { counts, lootUnits: a.lootUnits, lootMinted: a.lootMinted, seed: a.seed };
}

/** Fetch the beacon for a round and convert it to the EIP-2537 bytes
 *  submitOpen verifies on-chain. */
async function beaconSigFor(ctx: ToolContext, round: bigint): Promise<`0x${string}`> {
  const beacon = await fetchBeacon(round, ctx.drand);
  return toEip2537G1(beacon.signature);
}

export function gameTools(ctx: ToolContext): ToolDef[] {
  const claimKeys: ToolDef = {
    name: "loot_claim_keys",
    description:
      "Claim every key family that is claimable right now for a token: universal drip, streak, token drip, graduation, knife, and referral keys. Simulates each claim first and only sends the ones that would pay. Fixed gas per family, granted counts read from the receipts. Needs LOOT_AGENT_PRIVATE_KEY.",
    inputSchema: { token: addressInput },
    handler: async (input) => {
      const { account } = requireArmed(ctx);
      await ctx.guard.assertBeforeSend(ctx.publicClient);
      const token = assertAddress(input.token, "token");
      const wallet = account.address;

      // Streak and both drips are exact clock math (tools/streak.ts): the
      // deployed streak claim succeeds silently on zero grants, and a banked
      // drip's eth_call revert misreads as breakage. Both were real-agent QA
      // findings (2026-08-18); the clocks are computed off-chain instead.
      const nowSec = BigInt(Math.floor(ctx.now() / 1000));
      const [player, lastUni] = await Promise.all([
        ctx.publicClient.readContract({
          address: ctx.book.ledger,
          abi: LEDGER_ABI,
          functionName: "playerOf",
          args: [token, wallet],
        }) as Promise<unknown>,
        ctx.publicClient.readContract({
          address: ctx.book.ledger,
          abi: LEDGER_ABI,
          functionName: "lastUniversalDrip",
          args: [wallet],
        }) as Promise<bigint | number>,
      ]);

      const families: Array<Record<string, unknown>> = [];
      let familiesClaimed = 0;
      let keysGranted = 0;
      for (const f of KEY_FAMILIES) {
        const data = f.tokenArg
          ? encodeFunctionData({ abi: LEDGER_ABI, functionName: f.fn as "claimStreakKeys", args: [token] })
          : encodeFunctionData({ abi: LEDGER_ABI, functionName: "claimUniversalDrip" });
        if (f.family === "streak" || f.family === "token_drip" || f.family === "universal_drip") {
          const st =
            f.family === "streak"
              ? streakStatus(player as StreakPlayer, nowSec)
              : f.family === "token_drip"
                ? tokenDripStatus(player as StreakPlayer, nowSec)
                : universalDripStatus(lastUni, nowSec);
          if (!st.claimable) {
            families.push({ family: f.family, claimable: false, reason: st.reason });
            continue;
          }
        } else {
          // eth_call as the wallet: success means the claim executes right now
          try {
            await ctx.publicClient.call({ account: wallet, to: ctx.book.ledger, data });
          } catch (e) {
            families.push({ family: f.family, claimable: false, reason: reasonOf(e) });
            continue;
          }
        }
        const { hash, receipt } = await sendAndConfirm(ctx, { to: ctx.book.ledger, data, gas: f.gas }, f.family);
        const { granted, byTier } = grantedIn(receipt.logs, wallet);
        familiesClaimed += 1;
        keysGranted += granted;
        families.push({
          family: f.family,
          claimable: true,
          granted,
          ...(granted > 0 ? { granted_by_tier: byTier } : {}),
          tx: hash,
          ...(f.family === "universal_drip" && granted === 0
            ? { note: "first ever drip claim arms the 12h clock and grants nothing; later claims pay" }
            : {}),
        });
      }
      return { wallet, token, families, families_claimed: familiesClaimed, keys_granted: keysGranted };
    },
  };

  const openBox: ToolDef = {
    name: "loot_open_box",
    description:
      "Open loot boxes: spends one key of the chosen tier plus a slice of the unopened box pile now, waits for the pinned drand round, fetches the public beacon, and settles on-chain. Key source auto prefers a token-scoped key and falls back to a universal key. Reports the settled tier counts and loot minted. Needs LOOT_AGENT_PRIVATE_KEY.",
    inputSchema: {
      token: addressInput,
      tier: z.enum(["common", "rare", "epic", "legendary"]).optional(),
      key_source: z.enum(["auto", "token", "universal"]).optional(),
    },
    handler: async (input) => {
      const { account } = requireArmed(ctx);
      await ctx.guard.assertBeforeSend(ctx.publicClient);
      const token = assertAddress(input.token, "token");
      const tierName = (input.tier as TierName | undefined) ?? "common";
      const tier = TIER_INDEX[tierName];
      const source = (input.key_source as "auto" | "token" | "universal" | undefined) ?? "auto";
      const wallet = account.address;

      const [tokenKeys, universalKeys, boxes] = await Promise.all([
        ctx.publicClient.readContract({ address: ctx.book.ledger, abi: LEDGER_ABI, functionName: "keysOf", args: [token, wallet] }),
        ctx.publicClient.readContract({ address: ctx.book.ledger, abi: LEDGER_ABI, functionName: "keysOf", args: [ZERO_ADDRESS, wallet] }),
        ctx.publicClient.readContract({ address: ctx.book.ledger, abi: LEDGER_ABI, functionName: "unopenedBoxesOf", args: [token, wallet] }),
      ]);
      const hasToken = (tokenKeys as readonly bigint[])[tier]! > 0n;
      const hasUniversal = (universalKeys as readonly bigint[])[tier]! > 0n;
      let useUniversalKey: boolean;
      if (source === "token") {
        if (!hasToken) throw new Error(`no ${tierName} key scoped to this token. Try key_source auto or universal.`);
        useUniversalKey = false;
      } else if (source === "universal") {
        if (!hasUniversal) throw new Error(`no universal ${tierName} key in this wallet.`);
        useUniversalKey = true;
      } else {
        if (hasToken) useUniversalKey = false;
        else if (hasUniversal) useUniversalKey = true;
        else throw new Error(`no ${tierName} key for this token and no universal ${tierName} key. Buy and hold to earn keys, or claim pending key families first (loot_claim_keys).`);
      }
      if ((boxes as bigint) === 0n) {
        throw new Error("no unopened boxes for this token. Boxes accrue from buying and holding through risk.");
      }

      // Simulate first: a doomed request throws the contract's own reason
      // before anything is spent.
      try {
        await ctx.publicClient.simulateContract({
          address: ctx.book.ledger,
          abi: LEDGER_ABI,
          functionName: "requestOpen",
          args: [token, tier, useUniversalKey],
          account: wallet,
        });
      } catch (e) {
        throw new Error(`requestOpen would fail: ${reasonOf(e)}. Nothing was sent.`);
      }

      const { hash: requestTx, receipt: requestReceipt } = await sendAndConfirm(
        ctx,
        {
          to: ctx.book.ledger,
          data: encodeFunctionData({ abi: LEDGER_ABI, functionName: "requestOpen", args: [token, tier, useUniversalKey] }),
          gas: REQUEST_OPEN_GAS,
        },
        "requestOpen",
      );
      // openFlow.ts law: the AUTHORITATIVE id/round/boxes come from the event.
      const reqEv = parseEventLogs({ abi: LEDGER_ABI, eventName: "OpenRequested", logs: requestReceipt.logs })[0];
      if (!reqEv) throw new Error(`requestOpen mined (${requestTx}) but no OpenRequested event. Wrong contract?`);
      const { id, round, boxes: takenBoxes } = reqEv.args as { id: bigint; round: bigint; boxes: bigint };

      // Everything past this point has already spent the key and the boxes;
      // a failure leaves a pending request loot_settle_opens can finish.
      try {
        const waitMs = msUntilRound(round, ctx.now());
        if (waitMs > 600_000) {
          throw new Error(`pinned drand round ${round} is unexpectedly far in the future (${Math.round(waitMs / 1000)}s)`);
        }
        if (waitMs > 0) await ctx.sleep(waitMs + 2_000);
        const drandSig = await beaconSigFor(ctx, round);
        const { hash: submitTx, receipt: submitReceipt } = await sendAndConfirm(
          ctx,
          {
            to: ctx.book.ledger,
            data: encodeFunctionData({ abi: LEDGER_ABI, functionName: "submitOpen", args: [id, drandSig] }),
            gas: SUBMIT_OPEN_GAS,
          },
          "submitOpen",
        );
        const settled = parseSettled(submitReceipt.logs, id, takenBoxes);
        return {
          id: id.toString(),
          token,
          tier: tierName,
          used_universal_key: useUniversalKey,
          boxes_opened: takenBoxes.toString(),
          round: round.toString(),
          counts: settled.counts,
          loot_units: settled.lootUnits.toString(),
          loot_minted_wei: settled.lootMinted.toString(),
          loot_minted: formatEther(settled.lootMinted),
          request_tx: requestTx,
          submit_tx: submitTx,
        };
      } catch (e) {
        throw new Error(
          `open request ${id} is spent but not settled: ${shortError(e)}. The boxes and key are already committed on-chain; run loot_settle_opens to finish it (settlement is permissionless and loses nothing).`,
        );
      }
    },
  };

  const settleOpens: ToolDef = {
    name: "loot_settle_opens",
    description:
      "Finish pending box opens: submitOpen is permissionless, so any wallet can settle any request once its drand round is published. Pass ids, or let it scan the newest requests on the ledger. Skips settled requests and rounds that are not published yet. Needs LOOT_AGENT_PRIVATE_KEY (to send; the opened loot always credits the requesting wallet).",
    inputSchema: {
      ids: z.array(z.number().int().min(1)).optional(),
      wallet: addressInput.optional().describe("only settle requests from this wallet"),
      scan_last: z.number().int().min(1).max(1000).optional().describe("how many newest request ids to scan when ids is not given, default 200"),
    },
    handler: async (input) => {
      requireArmed(ctx);
      await ctx.guard.assertBeforeSend(ctx.publicClient);
      const walletFilter = input.wallet ? assertAddress(input.wallet, "wallet").toLowerCase() : null;

      let ids: bigint[];
      if (Array.isArray(input.ids) && input.ids.length > 0) {
        ids = input.ids.map((i) => BigInt(i as number));
      } else {
        const next = (await ctx.publicClient.readContract({
          address: ctx.book.ledger,
          abi: LEDGER_ABI,
          functionName: "nextOpenRequestId",
        })) as bigint;
        const scan = BigInt((input.scan_last as number | undefined) ?? 200);
        const from = next - scan > 1n ? next - scan : 1n;
        ids = [];
        for (let id = from; id < next; id++) ids.push(id);
        if (ids.length === 0) return { scanned: 0, settled: [], skipped: [], note: "no open requests exist on this ledger yet" };
      }

      const settled: Array<Record<string, unknown>> = [];
      const skipped: Array<{ id: string; reason: string }> = [];
      const sigCache = new Map<bigint, `0x${string}`>();
      for (const id of ids) {
        const r = (await ctx.publicClient.readContract({
          address: ctx.book.ledger,
          abi: LEDGER_ABI,
          functionName: "openRequests",
          args: [id],
        })) as readonly [`0x${string}`, `0x${string}`, bigint, bigint, boolean, bigint];
        const [reqWallet, reqToken, round, boxes, isSettled] = r;
        if (reqWallet === ZERO_ADDRESS) continue; // no such request
        if (isSettled) continue; // already done, nothing to report
        if (walletFilter && reqWallet.toLowerCase() !== walletFilter) continue;
        const waitMs = msUntilRound(round, ctx.now());
        if (waitMs > 0) {
          skipped.push({ id: id.toString(), reason: `drand round ${round} not published yet, about ${Math.ceil(waitMs / 1000)}s away` });
          continue;
        }
        try {
          let sig = sigCache.get(round);
          if (!sig) {
            sig = await beaconSigFor(ctx, round);
            sigCache.set(round, sig);
          }
          const data = encodeFunctionData({ abi: LEDGER_ABI, functionName: "submitOpen", args: [id, sig] });
          // simulate first: BadRequest/InvalidBeacon surface honestly, no gas spent
          await ctx.publicClient.call({ account: ctx.account!.address, to: ctx.book.ledger, data });
          const { hash, receipt } = await sendAndConfirm(ctx, { to: ctx.book.ledger, data, gas: SUBMIT_OPEN_GAS }, `submitOpen(${id})`);
          const parsed = parseSettled(receipt.logs, id, boxes);
          settled.push({
            id: id.toString(),
            wallet: reqWallet,
            token: reqToken,
            boxes: boxes.toString(),
            counts: parsed.counts,
            loot_units: parsed.lootUnits.toString(),
            loot_minted_wei: parsed.lootMinted.toString(),
            tx: hash,
          });
        } catch (e) {
          skipped.push({ id: id.toString(), reason: reasonOf(e) });
        }
      }
      return { scanned: ids.length, settled, skipped };
    },
  };

  const claimLoot: ToolDef = {
    name: "loot_claim_loot",
    description:
      "Claim this wallet's pending pot share for a token from the ledger. Pays native ETH to the caller, any second, any size. The claimed amount is read from the receipt's Claimed event. Needs LOOT_AGENT_PRIVATE_KEY.",
    inputSchema: { token: addressInput },
    handler: async (input) => {
      const { account } = requireArmed(ctx);
      await ctx.guard.assertBeforeSend(ctx.publicClient);
      const token = assertAddress(input.token, "token");
      const pending = (await ctx.publicClient.readContract({
        address: ctx.book.ledger,
        abi: LEDGER_ABI,
        functionName: "pendingWeth",
        args: [token, account.address],
      })) as bigint;
      if (pending === 0n) {
        // an empty pot is a NORMAL state, not an error (real-agent QA finding
        // 2026-08-18 phase C: agents scripting flows had to catch this)
        return {
          status: "nothing_to_claim",
          token,
          wallet: account.address,
          claimed_wei: "0",
          note: "pendingWeth is 0 for this wallet and token. Open boxes and hold loot while the pot fills.",
        };
      }
      const { hash, receipt } = await sendAndConfirm(
        ctx,
        { to: ctx.book.ledger, data: encodeFunctionData({ abi: LEDGER_ABI, functionName: "claim", args: [token] }), gas: LOOT_CLAIM_GAS },
        "claim",
      );
      let amount = 0n;
      for (const ev of parseEventLogs({ abi: LEDGER_ABI, eventName: "Claimed", logs: receipt.logs })) {
        const a = ev.args as { wallet: string; amount: bigint };
        if (a.wallet.toLowerCase() === account.address.toLowerCase()) amount += a.amount;
      }
      return {
        status: "success",
        token,
        wallet: account.address,
        claimed_wei: amount.toString(),
        claimed_eth: formatEther(amount),
        tx: hash,
        block_number: receipt.blockNumber.toString(),
      };
    },
  };

  const claimRails: ToolDef = {
    name: "loot_claim_rails",
    description:
      "Claim everything this wallet can from the trader rails: recent closed daily prize boards (simulated first, only paying days are sent), the 12h rank drip, and any season promo keys. The v3 era cashback lane does not exist on v4. Needs LOOT_AGENT_PRIVATE_KEY.",
    inputSchema: {
      days_back: z.number().int().min(1).max(30).optional().describe("closed days to scan for prizes, default 5"),
    },
    handler: async (input) => {
      const { account } = requireArmed(ctx);
      await ctx.guard.assertBeforeSend(ctx.publicClient);
      const wallet = account.address;
      const daysBack = (input.days_back as number | undefined) ?? 5;
      const today = Math.floor(ctx.now() / 1000 / 86_400);

      const prizes: Array<Record<string, unknown>> = [];
      let totalPrize = 0n;
      for (let day = today - 1; day >= today - daysBack; day--) {
        const swept = (await ctx.publicClient.readContract({
          address: ctx.book.rails,
          abi: RAILS_ABI,
          functionName: "daySwept",
          args: [day],
        })) as boolean;
        if (swept) {
          prizes.push({ day, status: "swept", reason: "day swept, the unclaimed remainder rolled forward" });
          continue;
        }
        // chain truth (ranking-rewards.ts law): the wallet's own claimPrize,
        // simulated. Success IS the exact payable amount.
        let amount: bigint;
        try {
          const sim = await ctx.publicClient.simulateContract({
            address: ctx.book.rails,
            abi: RAILS_ABI,
            functionName: "claimPrize",
            args: [day],
            account: wallet,
          });
          amount = sim.result as bigint;
        } catch (e) {
          prizes.push({ day, status: "not_claimable", reason: reasonOf(e) });
          continue;
        }
        if (amount === 0n) {
          prizes.push({ day, status: "not_claimable", reason: "prize is zero for this rank and pool" });
          continue;
        }
        const { hash, receipt } = await sendAndConfirm(
          ctx,
          { to: ctx.book.rails, data: encodeFunctionData({ abi: RAILS_ABI, functionName: "claimPrize", args: [day] }), gas: RAILS_CLAIM_GAS },
          `claimPrize(${day})`,
        );
        const ev = parseEventLogs({ abi: RAILS_ABI, eventName: "PrizeClaimed", logs: receipt.logs }).find(
          (x) => (x.args as { wallet: string }).wallet.toLowerCase() === wallet.toLowerCase(),
        );
        const paid = ev ? (ev.args as { amount: bigint }).amount : amount;
        totalPrize += paid;
        prizes.push({
          day,
          status: "claimed",
          amount_wei: paid.toString(),
          amount_eth: formatEther(paid),
          rank: ev ? (ev.args as { rank: bigint }).rank.toString() : null,
          tx: hash,
        });
      }

      const railsGrant = async (
        fn: "claimRankDrip" | "claimSeasonPromoKeys",
        firstCallNote: string | null,
      ): Promise<Record<string, unknown>> => {
        const data = encodeFunctionData({ abi: RAILS_ABI, functionName: fn });
        try {
          await ctx.publicClient.call({ account: wallet, to: ctx.book.rails, data });
        } catch (e) {
          return { claimed: false, reason: reasonOf(e) };
        }
        const { hash, receipt } = await sendAndConfirm(ctx, { to: ctx.book.rails, data, gas: RAILS_CLAIM_GAS }, fn);
        const { granted, byTier } = grantedIn(receipt.logs, wallet);
        return {
          claimed: true,
          granted,
          ...(granted > 0 ? { granted_by_tier: byTier } : {}),
          tx: hash,
          ...(granted === 0 && firstCallNote ? { note: firstCallNote } : {}),
        };
      };
      const rankDrip = await railsGrant("claimRankDrip", "first ever rank drip claim arms the 12h clock and grants nothing; later claims pay");
      const seasonPromo = await railsGrant("claimSeasonPromoKeys", null);

      return {
        wallet,
        days_scanned: daysBack,
        prizes,
        total_prize_wei: totalPrize.toString(),
        total_prize_eth: formatEther(totalPrize),
        rank_drip: rankDrip,
        season_promo: seasonPromo,
      };
    },
  };

  return [claimKeys, openBox, settleOpens, claimLoot, claimRails];
}
