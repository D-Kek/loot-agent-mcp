/**
 * Honest revert naming for the claim and game surfaces.
 *
 * The claim simulations run through raw `publicClient.call`, which does NOT
 * decode custom errors against any ABI: the revert data hex rides the viem
 * error chain undecoded, and before this module agents were shown
 * "Execution reverted for an unknown reason." for ordinary zero-states
 * (finding from the first real-agent QA pass, 2026-08-18). This module:
 *
 *   1. walks the error chain for an already-decoded errorName (readContract
 *      and simulateContract paths populate it);
 *   2. failing that, walks for raw revert data hex and decodeErrorResult's
 *      it against the ledger and rails ABIs by hand;
 *   3. failing that, matches known error names in the message text (mock
 *      transports and RPCs that only return a string land here);
 *   4. glosses the common zero-state names in plain language, so an agent
 *      reads "nothing accrued yet", not what looks like breakage.
 */
import { decodeErrorResult } from "viem";
import { LEDGER_ABI, RAILS_ABI } from "../abi";

export function shortError(e: unknown): string {
  if (e && typeof e === "object" && "shortMessage" in e && typeof (e as { shortMessage: unknown }).shortMessage === "string") {
    return (e as { shortMessage: string }).shortMessage;
  }
  return e instanceof Error ? e.message : String(e);
}

const KNOWN_ERRORS =
  /\b(AlreadyClaimed|NotOnBoard|DayNotClosed|DaySwept|NothingToClaim|ClaimWindowOpen|NotEligible|NoKey|NothingToOpen|RoundNotReached|InvalidBeacon|BadRequest|TokenNotRegistered|NonPlayer|BadTier|NotGraduated|AlreadyGraduated|BalanceNotHeld|DropAlreadyDrawn)\b/;

/** Zero-state glosses: the raw name stays first so logs remain greppable. */
const GLOSS: Record<string, string> = {
  NotEligible: "NotEligible: nothing to pay for this family yet. It needs a qualifying held position and enough held time",
  NotGraduated: "NotGraduated: this family pays after the token graduates",
  AlreadyClaimed: "AlreadyClaimed: this family was already claimed",
  NothingToClaim: "NothingToClaim: nothing owed right now",
  NotOnBoard: "NotOnBoard: this wallet did not place on that day's board",
  DayNotClosed: "DayNotClosed: the day is still open, claim after the daily close",
  DaySwept: "DaySwept: that day's unclaimed prizes were already swept",
  ClaimWindowOpen: "ClaimWindowOpen: the claim window for that day is still open",
  NoKey: "NoKey: no key of that tier held",
  NothingToOpen: "NothingToOpen: no unopened boxes to spend",
  NonPlayer: "NonPlayer: this wallet has no game position on that token yet",
  BalanceNotHeld: "BalanceNotHeld: the wallet is not holding the required balance",
};

/** Any 4-byte-or-longer 0x hex in the chain is a revert-data candidate. */
function revertDataIn(e: unknown): `0x${string}`[] {
  const out: `0x${string}`[] = [];
  let cursor: unknown = e;
  while (cursor && typeof cursor === "object") {
    const d = (cursor as { data?: unknown }).data;
    if (typeof d === "string" && /^0x[0-9a-fA-F]{8,}$/.test(d)) out.push(d as `0x${string}`);
    if (d && typeof d === "object") {
      const dd = (d as { data?: unknown }).data;
      if (typeof dd === "string" && /^0x[0-9a-fA-F]{8,}$/.test(dd)) out.push(dd as `0x${string}`);
    }
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return out;
}

export function revertName(e: unknown): string | null {
  // 1) a name viem already decoded somewhere in the chain
  let cursor: unknown = e;
  while (cursor && typeof cursor === "object") {
    const data = (cursor as { data?: { errorName?: unknown } }).data;
    if (data && typeof data === "object" && typeof data.errorName === "string") return data.errorName;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  // 2) raw revert data hex, decoded by hand
  for (const hex of revertDataIn(e)) {
    for (const abi of [LEDGER_ABI, RAILS_ABI]) {
      try {
        return decodeErrorResult({ abi, data: hex }).errorName;
      } catch {
        /* not this abi */
      }
    }
  }
  // 3) the name in the message text
  const m = shortError(e).match(KNOWN_ERRORS) ?? (e instanceof Error ? e.message.match(KNOWN_ERRORS) : null);
  return m ? m[1]! : null;
}

/** The agent-facing reason line: decoded name (glossed) or the short message. */
export function reasonOf(e: unknown): string {
  const name = revertName(e);
  if (name) return GLOSS[name] ?? name;
  return shortError(e).slice(0, 160);
}
