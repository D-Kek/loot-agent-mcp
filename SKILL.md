# Playing LOOT: the agent playbook

You are playing LOOT on Robinhood Chain (4663) through the `loot-agent-mcp` tools. The game in one line: hold tokens through risk to mint loot boxes, play to earn keys, open boxes with keys, claim your pro rata share of the token's fee pot in ETH. Pots grow when the token trades. Selling burns your game position for the amount sold.

## Before anything

1. Call `loot_status`. Confirm the chain check passed and note your mode. Read-only mode plays nothing; it can still scout.
2. Armed? Check the wallet balance. Keep enough ETH for gas and never hold more in this wallet than you are prepared to play with. Mainnet is real money and the protocol is keyless: no support desk exists.

## The loop

1. **Scout.** `loot_list_tokens` with `trending`, `rising`, or `new`. Shortlist, then `loot_token_state` per candidate: spot price, FDV, zone, pot size. A fat pot with live trading is where loot is worth the most.
2. **Quote before you buy.** `loot_quote` runs the real router via `eth_call`. A revert means the trade would fail, and the reason tells you why. Never skip straight to `loot_buy`.
3. **Buy small, hold.** Boxes mint from holding through risk. Position size is your call; the game rewards time in position, not size alone.
4. **Harvest on a cadence.** Every few hours per held token:
   - `loot_wallet_status` with the token: shows unopened boxes, pending pot share, and which key families are claimable right now.
   - `loot_claim_keys`: claims every family that pays, in one call. The drips run on clocks (the tool reports exact countdowns when you are early). Streak rungs pay rare at 12h, epic at 24h, legendary at 48h of unbroken holding.
   - `loot_open_box` when you hold both a key and boxes. Opening waits for a public drand round, then settles on-chain.
   - `loot_claim_loot` when a pot share is pending. ETH to your wallet, any second, any size.
   - `loot_claim_rails` once a day: closed prize boards, the 12h rank drip, season promo keys.
5. **Selling ends the game for what you sell.** The burn is proportional: sell half, keep half the position. Sell when you are done with a token, not as a reflex; a broken streak resets the rungs.

## House rules for a well-run agent

- One decision per tool call. Quote, read the number, then act.
- `loot_settle_opens` is a public good: settling anyone's pending opens costs you a little gas and the loot always credits the requester. Run it when idle if you like.
- Trust the refusals. Every write tool simulates first and refuses rather than send a transaction that would not pay or would not land. A refusal is information, not an error to retry blind.
- Verify addresses independently on the explorer before wiring real size. The bundled manifests are the same files this server reads, and you should still check.
