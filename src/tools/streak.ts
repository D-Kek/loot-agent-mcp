/**
 * Off-chain game-clock math, mirroring the deployed LootLedgerV4 claim lanes
 * exactly (packages/contracts/src/v4/LootLedgerV4.sol). Two reasons this
 * exists, both real-agent QA findings (2026-08-18):
 *
 *   1. claimStreakKeys succeeds SILENTLY when no rung is due, so an eth_call
 *      simulation cannot tell "will grant" from "will grant zero" and a
 *      zero-pay claim spent gas.
 *   2. after a drip pays, its eth_call sim reverts NotEligible, which agents
 *      read as a broken position; the true state is "banked, next drip in
 *      about Nh" and it is exact clock math.
 *
 * Contract law mirrored here:
 *   streak:   anchor = max(lastOutgoingAt, qualifyingSince); a rung pays when
 *             elapsed >= threshold AND its bit is unclaimed; thresholds rare
 *             12h (bit 1) / epic 24h (bit 2) / legendary 48h (bit 4)
 *             (LootConstantsV31.STREAK_RUNG_*).
 *   token drip:     eff = max(lastDrip4h, qualifyingSince); pays
 *                   floor(elapsed/4h) commons (DRIP_TOKEN_INTERVAL).
 *   universal drip: lastUniversalDrip[wallet]; 0 = first claim arms the
 *                   clock; pays floor(elapsed/12h) universal commons
 *                   (DRIP_UNIVERSAL_INTERVAL).
 */

/** viem decodes uints of 48 bits or fewer as number (uint40 fields here),
 *  and mocks hand in bigints: accept both, normalize at entry. */
export interface StreakPlayer {
  qualifying: boolean;
  lastOutgoingAt: number | bigint;
  qualifyingSince: number | bigint;
  streakRungs: number | bigint;
  lastDrip4h?: number | bigint;
}

const RUNGS = [
  { name: "rare", bit: 1, secs: 12n * 3600n },
  { name: "epic", bit: 2, secs: 24n * 3600n },
  { name: "legendary", bit: 4, secs: 48n * 3600n },
] as const;

export type StreakStatus =
  | { claimable: true; due: string[] }
  | { claimable: false; reason: string };

export function streakStatus(p: StreakPlayer, nowSec: bigint): StreakStatus {
  if (!p.qualifying) {
    return { claimable: false, reason: "NotEligible: no qualifying held position on this token right now" };
  }
  const lastOut = BigInt(p.lastOutgoingAt);
  const since = BigInt(p.qualifyingSince);
  const anchor = lastOut > since ? lastOut : since;
  const elapsed = nowSec > anchor ? nowSec - anchor : 0n;
  const rungs = Number(p.streakRungs);
  const due: string[] = [];
  let next: { name: string; inSecs: bigint } | null = null;
  for (const r of RUNGS) {
    if ((rungs & r.bit) !== 0) continue; // already claimed this hold
    if (elapsed >= r.secs) due.push(r.name);
    else if (next === null) next = { name: r.name, inSecs: r.secs - elapsed };
  }
  if (due.length > 0) return { claimable: true, due };
  if (next === null) {
    return { claimable: false, reason: "all three streak rungs already claimed for this hold. Selling resets the streak" };
  }
  return {
    claimable: false,
    reason: `no streak rung due yet. Next rung (${next.name}) pays in about ${fmtWait(next.inSecs)} of continued holding without selling`,
  };
}

function fmtWait(secs: bigint): string {
  const hours = Number(secs / 3600n);
  const mins = Number((secs % 3600n) / 60n);
  return `${hours}h ${mins}m`;
}

const DRIP_TOKEN_INTERVAL = 4n * 3600n;
const DRIP_UNIVERSAL_INTERVAL = 12n * 3600n;

export type DripStatus = { claimable: true; pays: number } | { claimable: false; reason: string };

/** claimTokenDrip mirror: pays floor((now - max(lastDrip4h, qualifyingSince)) / 4h). */
export function tokenDripStatus(p: StreakPlayer, nowSec: bigint): DripStatus {
  if (!p.qualifying) {
    return { claimable: false, reason: "NotEligible: no qualifying held position on this token right now" };
  }
  const last = BigInt(p.lastDrip4h ?? 0);
  const since = BigInt(p.qualifyingSince);
  const eff = last > since ? last : since;
  const n = nowSec > eff ? (nowSec - eff) / DRIP_TOKEN_INTERVAL : 0n;
  if (n > 0n) return { claimable: true, pays: Number(n) };
  const wait = eff + DRIP_TOKEN_INTERVAL - nowSec;
  return {
    claimable: false,
    reason: `token drip banked. Next common key pays in about ${fmtWait(wait)} of continued qualifying hold`,
  };
}

/** claimUniversalDrip mirror: 0 = arming claim; else floor(elapsed / 12h). */
export function universalDripStatus(lastUniversalDrip: number | bigint, nowSec: bigint): DripStatus {
  const last = BigInt(lastUniversalDrip);
  if (last === 0n) return { claimable: true, pays: 0 };
  const n = nowSec > last ? (nowSec - last) / DRIP_UNIVERSAL_INTERVAL : 0n;
  if (n > 0n) return { claimable: true, pays: Number(n) };
  const wait = last + DRIP_UNIVERSAL_INTERVAL - nowSec;
  return {
    claimable: false,
    reason: `universal drip banked. Next universal common pays in about ${fmtWait(wait)}`,
  };
}
