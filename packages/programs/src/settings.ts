import type { Clock } from "./clock.js";
import type { Termination } from "./tree.js";

export const toolTokenVariable = "SUPER_AGENT_HUB_TOKEN";

export const conversationVariable = "SUPER_AGENT_CONVERSATION";
export const turnVariable = "SUPER_AGENT_TURN";

export interface ProgramSettings {
  readonly program: string;
  readonly model: string;
  readonly effort: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly clock: Clock;
  readonly client?: string;
  readonly codexConfig?: Readonly<Record<string, unknown>>;
  readonly processTree?: boolean;
  readonly termination?: Termination;
  readonly log?: (line: string) => void;
}

export function extraMcpVariable(index: number): string {
  return `SUPER_AGENT_EXTRA_MCP_TOKEN_${index}`;
}
