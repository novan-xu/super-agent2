import type { ExtraMcpServer, Provider } from "@super-agent2/protocol";
import type { BackgroundWork } from "./background.js";
import type { WriteBoundary } from "./write-guard.js";

export type ProgramEvent =
  | { readonly type: "session"; readonly session: string }
  | { readonly type: "capacity"; readonly tokens: number }
  | { readonly type: "usage"; readonly input: number | null; readonly cacheRead: number | null; readonly cacheWrite: number | null; readonly output: number | null; readonly reasoning: number | null; readonly costUsd: number | null }
  | { readonly type: "model"; readonly model: string; readonly effort: string | null }
  | { readonly type: "text"; readonly block: string; readonly delta: string }
  | { readonly type: "tool.started"; readonly call: string; readonly name: string; readonly input: string }
  | { readonly type: "tool.output"; readonly call: string; readonly delta: string }
  | { readonly type: "tool.finished"; readonly call: string; readonly output: string | null; readonly ok: boolean; readonly writtenPaths?: readonly string[] }
  | { readonly type: "turn.finished"; readonly outcome: "completed" | "interrupted"; readonly applied?: boolean }
  | { readonly type: "unavailable"; readonly reason: string; readonly until: number | null; readonly category?: "limit" | "problem" | "overload" }
  | { readonly type: "failed"; readonly reason: string; readonly lostSession: boolean };

export type ProgramListener = (event: ProgramEvent) => void;

export interface ToolEndpoint {
  readonly url: string;
  readonly token: string;
  readonly conversation: string;
  readonly turn: string;
}

export interface OpenOptions {
  readonly selection?: { readonly model: string; readonly effort: string };
  readonly session: string | null;
  readonly toolset?: "brain" | "worker" | "mail" | "classification";
  readonly tools: ToolEndpoint | null;
  readonly extraMcp?: readonly ExtraMcpServer[];
  readonly workspace: string;
  readonly boundary?: WriteBoundary;
}

export type SteerResult = "steered" | "queued";

export interface PromptImage {
  readonly path: string;
  readonly mediaType: string;
  readonly size: number;
}

export interface ProgramHandle {
  start(prompt: string, images?: readonly PromptImage[]): void;
  steer(text: string, images?: readonly PromptImage[]): Promise<SteerResult>;
  interrupt(): void;
  close(): Promise<void>;
  processId?(): number | undefined;
  background?(): BackgroundWork | null;
}

export type WorkerProgramName = Provider | "antigravity";

export interface ProgramAdapter<Name extends WorkerProgramName = Provider> {
  readonly provider: Name;
  readonly model: string;
  readonly effort: string;
  open(options: OpenOptions, listener: ProgramListener): ProgramHandle;
}

export type WorkerAdapter = ProgramAdapter<WorkerProgramName>;
