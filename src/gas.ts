/**
 * Fixed gas hints, in lockstep with the web trade lane.
 *
 * SOURCE OF TRUTH: apps/web/src/lib/gasHints.ts (GAS_HINTS[4]) and the
 * server lane's SWAP_GAS (apps/api trade router). LAW (CLAUDE.md): v4 trades
 * carry a FIXED 5,000,000 gas hint because every LOOT router swap also funds
 * the pool's fee-crank work queue; a measured-at-send limit could under-fund
 * the crank's 63/64 self-call. Gas estimation is banned on this lane; unused
 * gas is never charged, so the high hint costs nothing at execution.
 */
export const SWAP_GAS = 5_000_000n;
export const APPROVE_GAS = 250_000n;

/**
 * Game-lane fixed ceilings — SAME law, never estimated; unused gas is free.
 * Each value is the proven lane's own hint, re-derived from source:
 *
 *   GAME_KEY_CLAIM_GAS   apps/web/src/lib/v3/senders.ts GAME_CLAIM_GAS
 *                        (heaviest family: claimStreakKeys 3 grants /
 *                        claimReferralKeys' cross-contract consumeRares)
 *   UNIVERSAL_DRIP_GAS   apps/web/src/lib/v3/senders.ts DRIP_CLAIM_GAS
 *   LOOT_CLAIM_GAS       qa-scripts/_mnet-3-game.mjs claim (#191 lane 3,
 *                        live-proven on the v4.2 mainnet-shape run)
 *   REQUEST_OPEN_GAS     qa-scripts/_mnet-3-game.mjs requestOpen
 *   SUBMIT_OPEN_GAS      qa-scripts/_mnet-3-game.mjs submitOpen (on-chain
 *                        EIP-2537 BLS verify rides inside)
 *   RAILS_CLAIM_GAS      qa-scripts/_mnet-4c-prize-claim.mjs claimPrize;
 *                        also covers claimRankDrip/claimSeasonPromoKeys
 *                        (bounded grant loops, well under a prize send)
 */
export const GAME_KEY_CLAIM_GAS = 200_000n;
export const UNIVERSAL_DRIP_GAS = 120_000n;
export const LOOT_CLAIM_GAS = 800_000n;
export const REQUEST_OPEN_GAS = 1_500_000n;
export const SUBMIT_OPEN_GAS = 2_000_000n;
export const RAILS_CLAIM_GAS = 400_000n;

/**
 * Launch-ceremony fixed ceilings — same never-estimate law.
 *
 *   LAUNCH_EXECUTE_GAS  the web lane's own pinned literal (launch-real.ts
 *                       executeRealLaunch `{ gas: 9_000_000n }`: "the full
 *                       ceremony is ~6.9M gas on-chain; skip estimation
 *                       latency").
 *   LAUNCH_SUBMIT_GAS   submit() is escrow bookkeeping + the Submitted event
 *                       + a possible same-tx clamp refund (FactoryV31.sol);
 *                       the web lets the wallet estimate this one, this
 *                       package pins a generous ceiling instead (raw-key
 *                       sends carry no wallet estimator; unused gas is free).
 *   LAUNCH_CANCEL_GAS   cancel() is one status write + the refund transfer +
 *                       the Cancelled event; same generous-ceiling rule.
 */
export const LAUNCH_SUBMIT_GAS = 500_000n;
export const LAUNCH_EXECUTE_GAS = 9_000_000n;
export const LAUNCH_CANCEL_GAS = 300_000n;
