import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  attachmentLine, attachmentRelativePath, isNativeImage, MachineHandoff, type MachineInput, type MachineReply, type MachineRequest,
} from "@super-agent2/protocol";
import type { ProgramEvent, ProgramHandle, PromptImage } from "@super-agent2/programs";
import { withoutCredentials } from "./identity.js";
import { findExecutable } from "./programs.js";
import { defaultAdapters, engineExecutables, workerCodexConfig, type WorksOptions } from "./works.js";
import type { HeavyJobs } from "./heavy-jobs.js";

type Options = Pick<WorksOptions, "home" | "environment" | "send" | "adapters" | "findProgram" | "ledger" | "changed"> & { heavy: HeavyJobs };
type Result = Extract<ProgramEvent, { type: "failed" | "turn.finished" | "unavailable" }>;
type Part = Extract<MachineRequest, { type: "machine.part" }>;

function instructions(input: MachineInput, handoff: string, fresh: boolean) {
  return [
    "You are the owner's resident worker. Reply in Simplified Chinese. You can inspect and administer this machine, including its software and settings.",
    "Never change a code repository, worktree, remote, or project source, even if asked. Never run a command that writes there. Do not edit code, commit, push, file issues, or delegate edits yourself.",
    "For any repository change, refuse the edit, explain the hand-off and write a single JSON file for the brain at the following path before finishing:",
    handoff,
    'Format: {"repository":"owner/project","text":"Short request and relevant findings"}. Omit repository if uncertain. The hub forwards owner attachments. Do not include secrets.',
    "Keep machine load light. Run at most one heavy command at a time and wait for it to finish. Do not leave jobs running in the background.",
    input.context,
    fresh && input.summary ? `Previous conversation summary:\n${input.summary}` : "",
  ].filter(Boolean).join("\n");
}

function resident(input: MachineInput, options: Options) {
  const { conversation, turn, engine, model, effort } = input;
  const workspace = join(options.home, "machine-chat", conversation);
  const handoff = join(workspace, `handoff-${turn}.json`);
  const controller = new AbortController();
  const { signal } = controller;
  let handle: ProgramHandle | undefined;
  let finish: ((event: Result) => void) | undefined;
  let receivePart: ((part: Part) => void) | undefined;
  const send = (event: MachineReply["event"]) => {
    if (!signal.aborted) options.send({ type: "machine.event", event });
  };
  const material = async (message: MachineInput) => {
    const lines = [message.text];
    const images: PromptImage[] = [];
    for (const attachment of message.attachments) {
      const { id, mediaType, size } = attachment;
      const path = join(workspace, "attachments", attachmentRelativePath(attachment));
      mkdirSync(dirname(path), { recursive: true });
      rmSync(path, { force: true });
      writeFileSync(path, "", { flag: "wx" });
      let offset = 0;
      while (offset < size) {
        signal.throwIfAborted();
        const bytes = await new Promise<Buffer>((resolve, reject) => {
          const abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          receivePart = (part) => {
            if (part.id !== id || part.offset !== offset) return;
            signal.removeEventListener("abort", abort);
            receivePart = undefined;
            const bytes = Buffer.from(part.data ?? "", "base64");
            if (!bytes.length || offset + bytes.length > size) reject(new Error("Attachment transfer failed"));
            else resolve(bytes);
          };
          send({ type: "fetch", conversation, turn, id, offset });
        });
        appendFileSync(path, bytes);
        offset += bytes.length;
      }
      lines.push(attachmentLine(attachment, path));
      if (isNativeImage(mediaType)) images.push({ path, mediaType, size });
    }
    return { text: lines.join("\n"), images };
  };

  const listen = (event: ProgramEvent) => {
    switch (event.type) {
      case "session": case "text": case "tool.started": case "tool.output": case "tool.finished":
        send({ ...event, conversation, turn });
        break;
      case "failed": case "unavailable": case "turn.finished":
        finish?.(event);
    }
  };
  const run = async () => {
    const executable = engineExecutables[engine];
    const program = options.findProgram ? options.findProgram(executable) : findExecutable(executable, options.environment, process.platform);
    if (!program) throw new Error(`${executable} not found`);
    mkdirSync(workspace, { recursive: true });
    const { text, images } = await material(input);
    const adapter = (options.adapters ?? defaultAdapters)(engine, {
      program, model, effort, environment: withoutCredentials(options.environment), clock: { now: Date.now },
      client: "super-agent2-worker", codexConfig: workerCodexConfig, processTree: true,
    });
    let session = input.session;
    for (;;) {
      signal.throwIfAborted();
      const done = Promise.withResolvers<Result>();
      finish = done.resolve;
      handle = adapter.open({ session, tools: null, workspace }, listen);
      const pid = handle.processId?.();
      if (pid !== undefined) options.ledger?.add(pid);
      let result: Result;
      try {
        handle.start(`${instructions(input, handoff, session === null)}\n\nOwner:\n${text}`, images);
        result = await done.promise;
      } finally {
        const closing = handle;
        handle = undefined;
        await closing.close();
        if (pid !== undefined) options.ledger?.remove(pid);
      }
      if (result.type === "failed" && result.lostSession && session !== null) {
        session = null;
        send({ type: "session", session, conversation, turn });
        continue;
      }
      if (result.type !== "turn.finished") throw new Error(result.reason);
      if (result.outcome === "completed" && existsSync(handoff)) {
        const request = MachineHandoff.parse(JSON.parse(readFileSync(handoff, "utf8")));
        rmSync(handoff);
        send({ type: "handoff", conversation, turn, ...request });
      }
      return result.outcome;
    }
  };
  let pending = Promise.resolve();
  return {
    turn,
    run: () => options.heavy.run(signal, run),
    part: (message: Part) => receivePart?.(message),
    steer(message: MachineInput) {
      if (!handle) return;
      pending = pending.then(async () => {
        if (!handle || signal.aborted) return;
        const { text, images } = await material(message);
        if (await handle?.steer(text, images) === "steered") send({ type: "input.taken", input: message.input, conversation, turn });
      }).catch(() => undefined);
    },
    stop() {
      controller.abort();
      handle?.interrupt();
      finish?.({ type: "turn.finished", outcome: "interrupted" });
    },
  };
}

export function createResident(options: Options) {
  let current: ReturnType<typeof resident> | undefined;
  let closing = Promise.resolve();
  const stop = () => {
    current?.stop();
    current = undefined;
    return closing;
  };
  return {
    busy: () => current !== undefined,
    stop,
    receive(message: MachineRequest) {
      if (message.type !== "machine.input") {
        if (current?.turn !== message.turn) return;
        if (message.type === "machine.part") current.part(message);
        else void stop();
        return;
      }
      if (current?.turn === message.turn) return current.steer(message);
      const prior = stop();
      const job = resident(message, options);
      current = job;
      options.changed?.();
      const finish = (outcome: "completed" | "interrupted" | "failed", reason: string | null) => {
        if (current !== job) return;
        current = undefined;
        options.send({ type: "machine.event", event: { type: "turn.finished", conversation: message.conversation, turn: message.turn, outcome, reason } });
      };
      closing = prior.then(job.run).then((result) => finish(result, null), (error: unknown) => finish("failed", String(error))).finally(() => options.changed?.());
    },
  };
}
