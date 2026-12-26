import { z } from "zod";
import { antigravityMcp } from "./antigravity-mcp.js";
import type { OpenOptions, ProgramAdapter, ProgramEvent, ProgramHandle, ProgramListener } from "./program.js";
import { exitReason, invocationOf, type LineProcess, spawnLines } from "./process.js";
import type { ProgramSettings } from "./settings.js";

export function antigravityArguments(settings: ProgramSettings, session: string | null, mcp: readonly string[] = []): string[] {
  return [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--model",
    settings.model,
    "--effort",
    settings.effort,
    "--disable-slash-commands",
    ...mcp,
    ...(session === null ? [] : ["--conversation", session]),
    "--print=",
  ];
}

const Output = z.looseObject({ event: z.string() });

const Init = z.looseObject({
  conversation_id: z.string().optional(),
  init: z.looseObject({ model: z.string().optional() }).optional(),
});

const Step = z.looseObject({
  step_update: z.looseObject({
    conversation_id: z.string().optional(),
    step_index: z.number(),
    state: z.string(),
    step_type: z.string(),
    text_delta: z.string().optional(),
    tool_name: z.string().optional(),
    tool_info: z.looseObject({ name: z.string().optional(), parameters: z.unknown().optional(), output: z.unknown().optional() }).optional(),
  }),
});

const Result = z.looseObject({
  result: z.looseObject({
    conversation_id: z.string().optional(),
    status: z.string(),
    error: z.string().optional(),
    finished_reason: z.string().optional(),
  }),
});

const limitWords = /quota|rate.?limit|resource.?exhausted|too many requests|\b429\b/i;

const accessWords = /not (?:signed|logged) in|not logged into|(?:please|must) (?:sign|log) ?in|(?:sign|log) ?in to (?:continue|use)|(?:^|: )unauthori[sz]ed(?![\\/\w-]|\.\w)|(?:sign|log)[- ]?in (?:is )?required|(?:sign|log) ?in again|auth(?:entication)? (?:failed|required|error|timed out|expired)|(?:invalid|missing required) authentication|token (?:has )?(?:expired|been revoked)|invalid_grant|\b401 unauthori[sz]ed\b|\b403 forbidden\b|\b(?:code|status|http|error)[ :=(]{1,3}40[13]\b/i;

const accessCodes = /\bUNAUTHENTICATED\b|\bUnauthenticated\b/;

const accountWords = /\bcredits\b|spend.?cap|\bbalance\b|(?:account|global|service)[ -](?:quota|rate.?limit)/i;

const startupWords = /empty conversation id/i;

const crashWords = /\bpanic: |\bgoroutine \d+ \[/;

export const antigravityRetryDelays: readonly number[] = [2_000, 4_000, 8_000];

export type AntigravitySchedule = (run: () => void, milliseconds: number) => () => void;

const scheduleTimer: AntigravitySchedule = (run, milliseconds) => {
  const timer = setTimeout(run, milliseconds);
  return () => clearTimeout(timer);
};

export function antigravityFailure(reason: string): ProgramEvent {
  if (/conversation .* not found/i.test(reason)) {
    return { type: "failed", reason, lostSession: true };
  }
  if (accessWords.test(reason) || accessCodes.test(reason) || accountWords.test(reason)) return { type: "unavailable", reason, until: null, category: "problem" };
  if (startupWords.test(reason) || /capacity/i.test(reason)) return { type: "unavailable", reason, until: null, category: "overload" };
  if (limitWords.test(reason)) return { type: "unavailable", reason, until: null, category: "limit" };
  return { type: "failed", reason, lostSession: false };
}

export function antigravityResult(status: string, error: string | undefined, finishedReason: string | undefined): ProgramEvent {
  if (finishedReason === "interrupted") {
    return { type: "turn.finished", outcome: "interrupted" };
  }
  if (status === "SUCCESS" && finishedReason === undefined) {
    return { type: "turn.finished", outcome: "completed" };
  }
  const reason = error !== undefined && error !== "" ? error : `Antigravity ended the turn with ${finishedReason ?? status}`;
  return antigravityFailure(reason);
}

function exitFailure(reason: string): ProgramEvent {
  return crashWords.test(reason) ? { type: "failed", reason, lostSession: false } : antigravityFailure(reason);
}

function startupFailed(event: ProgramEvent): boolean {
  return event.type === "unavailable" && event.category === "overload" && startupWords.test(event.reason);
}

function toolFailed(state: string): boolean {
  return /err|fail|cancel|denied|reject/i.test(state);
}

function textOf(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function antigravityAdapter(settings: ProgramSettings, schedule: AntigravitySchedule = scheduleTimer): ProgramAdapter<"antigravity"> {
  return {
    provider: "antigravity",
    model: settings.model,
    effort: settings.effort,
    open: (options, listener) => openAntigravity(settings, options, listener, schedule),
  };
}

function openAntigravity(settings: ProgramSettings, options: OpenOptions, listener: ProgramListener, schedule: AntigravitySchedule): ProgramHandle {
  if (options.tools !== null) {
    throw new Error("Antigravity is not given the hub's tools");
  }
  const mcp = options.extraMcp?.length ? antigravityMcp(options.extraMcp) : undefined;
  let session = options.session;
  let current: LineProcess | undefined;
  let running = false;
  let stopping = false;
  let closed = false;
  let reportedModel = false;
  const begun = new Set<string>();
  const retired = new Map<LineProcess, Promise<unknown>>();
  const noted = new Set<string>();
  let prompt = "";
  let promptSession = session;
  let produced = false;
  let retries = 0;
  let cancelRetry: (() => void) | undefined;

  const logNotes = () => {
    for (const note of mcp?.notes() ?? []) {
      if (!noted.has(note)) {
        noted.add(note);
        settings.log?.(note);
      }
    }
  };

  const send = () => {
    (current ?? launch()).write({ event: "user", message: { content: prompt } });
  };

  const retry = (delay: number) => {
    const child = current;
    current = undefined;
    if (child !== undefined) {
      retired.set(child, child.exited);
      child.end();
      child.kill();
    }
    session = promptSession;
    cancelRetry = schedule(() => {
      cancelRetry = undefined;
      send();
    }, delay);
  };

  const conclude = (event: ProgramEvent) => {
    if (closed || !running) {
      return;
    }
    logNotes();
    const delay = antigravityRetryDelays[retries];
    if (!produced && delay !== undefined && startupFailed(event)) {
      retries += 1;
      settings.log?.(`Antigravity did not start the turn, trying again in ${delay / 1_000} s: ${event.type === "unavailable" ? event.reason : ""}`);
      retry(delay);
      return;
    }
    running = false;
    listener(event);
  };

  const onOutput = (child: LineProcess, raw: unknown) => {
    if (current !== child) {
      return;
    }
    const base = Output.safeParse(raw);
    if (!base.success) {
      return;
    }
    switch (base.data.event) {
      case "init": {
        const init = Init.safeParse(raw);
        if (!init.success) {
          return;
        }
        const id = init.data.conversation_id;
        if (session !== null && id !== undefined && id !== "" && id !== session) {
          stopping = true;
          child.kill();
          conclude({ type: "failed", reason: `Antigravity could not find the conversation ${session} to resume`, lostSession: true });
          return;
        }
        if (session === null && id !== undefined && id !== "") {
          session = id;
          listener({ type: "session", session: id });
        }
        const model = init.data.init?.model;
        if (model !== undefined && !reportedModel) {
          reportedModel = true;
          listener({ type: "model", model, effort: null });
        }
        return;
      }
      case "step_update": {
        if (!running) {
          return;
        }
        const step = Step.safeParse(raw);
        if (!step.success) {
          return;
        }
        const update = step.data.step_update;
        const where = update.conversation_id ?? session ?? "agy";
        if (update.step_type === "agent_response" && update.text_delta !== undefined && update.text_delta !== "") {
          produced = true;
          listener({ type: "text", block: `${where}:${update.step_index}`, delta: update.text_delta });
          return;
        }
        if (update.step_type !== "tool") {
          return;
        }
        produced = true;
        const call = `${where}:${update.step_index}`;
        const info = update.tool_info;
        if (!begun.has(call)) {
          begun.add(call);
          listener({
            type: "tool.started",
            call,
            name: update.tool_name ?? info?.name ?? "tool",
            input: JSON.stringify(info?.parameters ?? {}),
          });
        }
        if (update.state === "DONE" || toolFailed(update.state)) {
          listener({ type: "tool.finished", call, output: textOf(info?.output), ok: update.state === "DONE" });
        }
        return;
      }
      case "result": {
        if (!running) {
          return;
        }
        const result = Result.safeParse(raw);
        if (!result.success) {
          return;
        }
        const { status, error, finished_reason: finishedReason } = result.data.result;
        conclude(antigravityResult(status, error, finishedReason));
        return;
      }
    }
  };

  const launch = (): LineProcess => {
    let child: LineProcess | undefined;
    const started = spawnLines(invocationOf(settings.program, antigravityArguments(settings, session, mcp?.args)), {
      cwd: options.workspace,
      env: mcp === undefined ? settings.environment : { ...settings.environment, ...mcp.environment },
      onMessage: (message) => {
        if (child !== undefined) {
          onOutput(child, message);
        }
      },
      tree: settings.processTree === true,
      termination: settings.termination,
      log: settings.log,
    });
    child = started;
    current = started;
    void started.exited.then((exit) => {
      if (current === started) {
        current = undefined;
      }
      if (closed || retired.has(started)) {
        return;
      }
      if (stopping) {
        stopping = false;
        if (running) {
          running = false;
          listener({ type: "turn.finished", outcome: "interrupted" });
        }
        return;
      }
      conclude(exitFailure(exitReason("antigravity", exit, started.stderr())));
    });
    return started;
  };

  launch();

  return {
    start: (text) => {
      running = true;
      stopping = false;
      prompt = text;
      promptSession = session;
      produced = false;
      retries = 0;
      send();
    },
    steer: () => Promise.resolve("queued"),
    interrupt: () => {
      if (running && cancelRetry !== undefined) {
        cancelRetry();
        cancelRetry = undefined;
        running = false;
        queueMicrotask(() => {
          if (!closed) listener({ type: "turn.finished", outcome: "interrupted" });
        });
        return;
      }
      if (!running || current === undefined) {
        return;
      }
      stopping = true;
      current.kill();
    },
    close: async () => {
      closed = true;
      cancelRetry?.();
      cancelRetry = undefined;
      const child = current;
      current = undefined;
      try {
        if (child !== undefined) {
          child.end();
          child.kill();
          await child.exited;
        }
        await Promise.all(retired.values());
        logNotes();
      } finally {
        mcp?.close();
      }
    },
    processId: () => current?.pid,
  };
}
