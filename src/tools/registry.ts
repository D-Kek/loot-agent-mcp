import type { ToolContext } from "../context";
import { gameTools } from "./game";
import { launchTools } from "./launch";
import { readTools } from "./reads";
import { tradeTools } from "./trade";
import type { ToolDef } from "./types";

/** Every tool the server registers, reads first. Write tools are ALWAYS
 *  registered; in read-only mode their handlers refuse with an honest
 *  message instead of hiding (an agent should see what arming unlocks). */
export function buildTools(ctx: ToolContext): ToolDef[] {
  return [...readTools(ctx), ...tradeTools(ctx), ...gameTools(ctx), ...launchTools(ctx)];
}
