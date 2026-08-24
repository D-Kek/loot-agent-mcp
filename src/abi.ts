/**
 * Vendored minimal ABIs.
 *
 * ROUTER_ABI / ERC20_ABI / TOKEN_POOL_ABI / SLOT0_ABI are copied VERBATIM
 * from the web trade lane (apps/web/src/lib/contracts.ts + tradeTx.ts): tx
 * shapes are house law and the parity tests in tx-shape.test.ts pin the
 * encoded bytes against fixtures derived from those exact literals. If the
 * web lane changes, re-vendor here and the fixtures will tell you.
 *
 * LEDGER_ABI / RAILS_ABI are the read + claim surface of the deployed v4
 * game contracts. SOURCE: packages/contracts/src/v4/LootLedgerV4.sol and
 * TraderRailsV4.sol (the deployed line), cross-checked against the QA fleet's
 * proven reference env (qa-scripts/_v4cert-env.mjs).
 */
import { parseAbi } from "viem";

// apps/web/src/lib/contracts.ts ROUTER_ABI (verbatim) + the router's Buy/Sell
// events (qa-scripts/_v4cert-env.mjs, topic0-identical across generations).
export const ROUTER_ABI = [
  {
    type: "function",
    name: "buy",
    stateMutability: "payable",
    inputs: [
      { name: "token", type: "address" },
      { name: "minTokensOut", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [
      { name: "tokensOut", type: "uint256" },
      { name: "ethRefunded", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "buyUpTo",
    stateMutability: "payable",
    inputs: [
      { name: "token", type: "address" },
      { name: "sqrtPriceLimitX96", type: "uint160" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [
      { name: "tokensOut", type: "uint256" },
      { name: "ethSpent", type: "uint256" },
      { name: "ethRefunded", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "sellUpTo",
    stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" },
      { name: "tokensIn", type: "uint256" },
      { name: "sqrtPriceLimitX96", type: "uint160" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [
      { name: "ethOut", type: "uint256" },
      { name: "tokensSold", type: "uint256" },
      { name: "tokensRefunded", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "sell",
    stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" },
      { name: "tokensIn", type: "uint256" },
      { name: "minEthOut", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "ethOut", type: "uint256" }],
  },
  {
    type: "event",
    name: "Buy",
    inputs: [
      { name: "token", type: "address", indexed: true },
      { name: "buyer", type: "address", indexed: true },
      { name: "ethIn", type: "uint256", indexed: false },
      { name: "tokensOut", type: "uint256", indexed: false },
      { name: "ethRefunded", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "Sell",
    inputs: [
      { name: "token", type: "address", indexed: true },
      { name: "seller", type: "address", indexed: true },
      { name: "tokensIn", type: "uint256", indexed: false },
      { name: "ethOut", type: "uint256", indexed: false },
    ],
  },
] as const;

// apps/web/src/lib/contracts.ts ERC20_ABI (verbatim) + the metadata reads the
// token-state tool needs (MemeTokenV4 is a standard ERC20 on these).
export const ERC20_ABI = [
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "value", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

// apps/web/src/lib/tradeTx.ts TOKEN_POOL_ABI (verbatim): the pool comes from
// the TOKEN itself; on v4 rows pool() returns the slot0-selector-exact
// adapter, so the slot0 read below is byte-compatible across generations.
export const TOKEN_POOL_ABI = [
  { type: "function", name: "pool", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;

// apps/web/src/lib/tradeTx.ts SLOT0_ABI (verbatim).
export const SLOT0_ABI = [
  {
    type: "function",
    name: "slot0",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "sqrtPriceX96", type: "uint160" },
      { name: "tick", type: "int24" },
      { name: "observationIndex", type: "uint16" },
      { name: "observationCardinality", type: "uint16" },
      { name: "observationCardinalityNext", type: "uint16" },
      { name: "feeProtocol", type: "uint8" },
      { name: "unlocked", type: "bool" },
    ],
  },
] as const;

// LootLedgerV4 reads + the key-claim families + the open choreography.
// Field order in playerOf's Player tuple is the v3.1-verbatim ABI layout
// (LootLedgerV4.sol keeps arrivalGranted OUTSIDE the struct for exactly this
// reason; see the struct comment there before ever touching this).
export const LEDGER_ABI = parseAbi([
  "function unopenedBoxesOf(address token, address wallet) view returns (uint256)",
  "function keysOf(address scope, address wallet) view returns (uint64[4])",
  "function lootOf(address token, address wallet) view returns (uint256)",
  "function totalLoot(address token) view returns (uint256)",
  "function accWeiPerLoot(address token) view returns (uint256)",
  "function potReceived(address token) view returns (uint256)",
  "function pendingWeth(address token, address wallet) view returns (uint256)",
  "function zoneX100(address token) view returns (uint256)",
  "function isRegistered(address token) view returns (bool)",
  "function graduatedAt(address token) view returns (uint256)",
  "function buyVolWei(address token, address wallet) view returns (uint256)",
  "function lastUniversalDrip(address wallet) view returns (uint40)",
  "function playerOf(address token, address wallet) view returns ((uint112 unopenedBoxes, uint40 accrualStart, uint16 zoneX100, bool qualifying, uint40 lastOutgoingAt, uint40 qualifyingSince, uint40 lastDrip4h, uint40 rareBuyDay, uint40 deepBuyAt, uint8 streakRungs, bool gradClaimed, bool knifeClaimed, bool minnowIn, uint32 dropIndex, uint32 minnowIndex))",
  // key-claim families (loot_wallet_status simulates these to report claimability)
  "function claimStreakKeys(address token)",
  "function claimTokenDrip(address token)",
  "function claimUniversalDrip()",
  "function claimGraduationKey(address token)",
  "function claimKnifeKey(address token)",
  "function claimReferralKeys(address token)",
  // loot pot claim + the open choreography (stage 2 game tools ride these)
  "function claim(address token) returns (uint256 amount)",
  "function requestOpen(address token, uint8 tier, bool useUniversalKey) returns (uint256 id)",
  "function submitOpen(uint256 id, bytes drandSig) returns (uint256 lootUnits, uint256 lootMinted)",
  "function openRequests(uint256 id) view returns (address wallet, address token, uint64 round, uint112 boxes, bool settled, uint256 shareX18)",
  "function nextOpenRequestId() view returns (uint256)",
  // events the game tools parse out of receipts (LootLedgerV4.sol verbatim;
  // OpenRequested/OpenSettled cross-checked against the web's ledger-v31-abi.ts)
  "event KeyGranted(address indexed scope, address indexed wallet, uint8 tier, uint256 count, bytes32 source)",
  "event Claimed(address indexed token, address indexed wallet, uint256 amount)",
  "event OpenRequested(uint256 indexed id, address indexed token, address indexed wallet, uint8 tier, uint256 boxes, uint64 round)",
  "event OpenSettled(uint256 indexed id, bytes32 seed, uint256 lootUnits, uint256 lootMinted, uint256 mythicCount, uint256 legendaryCount, uint256 epicCount, uint256 rareCount, uint256 commonCount)",
  // errors, so simulateContract can name the refusal honestly. NOTE: the raw
  // publicClient.call sims do NOT auto-decode against these; tools/errors.ts
  // decodeErrorResult's the revert data hex against this ABI by hand.
  "error TokenNotRegistered()",
  "error NonPlayer()",
  "error NoKey()",
  "error NothingToOpen()",
  "error BadTier()",
  "error BadRequest()",
  "error RoundNotReached()",
  "error InvalidBeacon()",
  "error NotEligible()",
  "error NotGraduated()",
  "error AlreadyClaimed()",
  "error BalanceNotHeld()",
  "error AlreadyGraduated()",
  "error DropAlreadyDrawn()",
]);

// TraderRailsV4 welcome surface + the claim lanes (TraderRailsV4.sol; the
// prize shapes cross-checked against the web's RAILS_PRIZE_ABI in
// ranking-rewards.ts and qa-scripts/_mnet-4c-prize-claim.mjs). NOTE: the
// v3-era cashback lane is DEAD on v4 — the splitter routes the purse share
// to KingsPurseV4 directly (lane comment at TraderRailsV4.sol:87).
export const RAILS_ABI = parseAbi([
  "function welcomed(address wallet) view returns (bool)",
  "function tierMultiplierBpsOf(address wallet) view returns (uint256)",
  "function claimPrize(uint32 day) returns (uint256 amount)",
  "function claimRankDrip()",
  "function claimSeasonPromoKeys()",
  "function daySwept(uint32 day) view returns (bool)",
  "function rankOf(uint32 day, address wallet) view returns (uint256)",
  "function prizeAt(uint32 day, uint256 rank) view returns (uint256)",
  "function dayPool(uint32 day) view returns (uint256)",
  "function seasonRankOf(address wallet) view returns (uint8)",
  "event PrizeClaimed(uint32 indexed day, uint256 rank, address indexed wallet, uint256 amount)",
  "event RankDripClaimed(address indexed wallet, uint256 season, uint8 rank)",
  "event SeasonPromoClaimed(address indexed wallet, uint256 season, uint8 rank)",
  "error DayNotClosed()",
  "error DaySwept()",
  "error NotOnBoard()",
  "error AlreadyClaimed()",
  "error NothingToClaim()",
  "error ClaimWindowOpen()",
]);

// FactoryV31/FactoryV4 launch ceremony surface, vendored VERBATIM from the
// web launch lane (apps/web/src/lib/v3/launch-real.ts FACTORY_V31_ABI), which
// itself vendors the deployed packages/contracts/src/v3/FactoryV31.sol.
// submit/launch/cancel calldata shapes are identical across v3.1 and v4
// generations; only the launch event differs (v4's `pool` slot became the
// indexed bytes32 poolId) so both event forms ride along.
export const FACTORY_LAUNCH_ABI = parseAbi([
  "struct LaunchTicket { address submitter; address token; bytes32 nameHash; bytes32 tickerHash; address matchedRoot; bytes32 metadataHash; uint256 deadline; uint256 nonce; }",
  "struct Metadata { string tokenURI; string logoURI; string description; string website; string telegram; string twitter; }",
  "function submit(string name_, string ticker_, bytes32 metadataHash, uint256 devBuyWei) payable returns (uint256 id)",
  "function cancel(uint256 id)",
  "function launch(uint256 id, LaunchTicket t, bytes sig, string name_, string ticker_, bytes32 salt, Metadata meta, uint8 choice) payable returns (address token, address pool)",
  "event Submitted(uint256 indexed id, address indexed submitter, string name, string ticker, bytes32 metadataHash, uint256 devBuyWei)",
  "event Cancelled(uint256 indexed id, uint256 refunded)",
  "event TokenLaunchedV3(address indexed token, address indexed pool, address indexed submitter, uint8 choice, address tributeRoot, uint256 buyoutPaidWei, uint256 devBuyEth)",
  "event TokenLaunchedV4(address indexed token, bytes32 indexed poolId, address indexed submitter, uint8 choice, address tributeRoot, uint256 buyoutPaidWei, uint256 devBuyEth)",
]);

// LaunchGateV31 live buyout quote (launch-real.ts GATE_V31_ABI verbatim):
// the buyout value is ALWAYS re-quoted on-chain at launch time; the ticket's
// display figure is never trusted for money.
export const GATE_QUOTE_ABI = parseAbi(["function quoteBuyout(address root) view returns (uint256)"]);

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;
