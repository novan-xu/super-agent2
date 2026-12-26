import { FlowSketch, QuestionAnswer, type FlowDefinition } from "@super-agent2/protocol";
import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import { remoteName } from "../parts/app-path.js";
import { storageOf } from "../parts/browser-storage.js";

const fallback = new Map<string, string | null>();
const changes = new EventTarget();

function draftKey(kind: string, id: string) {
  return "super-agent2:draft:" + JSON.stringify([remoteName() ?? null, kind, id]);
}

function read(key: string) {
  if (fallback.has(key)) return fallback.get(key) ?? null;
  try {
    return storageOf()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  if (read(key) === value) return;
  const storage = storageOf();
  try {
    if (storage === undefined) fallback.set(key, value);
    else {
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
      fallback.delete(key);
    }
  } catch {
    fallback.set(key, value);
  }
  changes.dispatchEvent(new Event(key));
}

function parse(raw: string | null): unknown {
  try {
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

const answers = z.record(z.string(), QuestionAnswer.extend({ text: z.string() }));

export function useQuestionDraft(id: string) {
  const key = draftKey("question", id);
  const store = useMemo(() => ({
    subscribe(listener: () => void) {
      changes.addEventListener(key, listener);
      window.addEventListener("storage", listener);
      return () => {
        changes.removeEventListener(key, listener);
        window.removeEventListener("storage", listener);
      };
    },
    snapshot: () => read(key),
    clear: () => write(key, null),
  }), [key]);
  const raw = useSyncExternalStore(store.subscribe, store.snapshot, () => null);
  const draft = useMemo(() => answers.safeParse(parse(raw)).data ?? {}, [raw]);
  function update(answer: QuestionAnswer) {
    const next = { ...draft, [answer.question]: answer };
    if (!answer.text && !answer.options.length) delete next[answer.question];
    write(key, Object.keys(next).length ? JSON.stringify(next) : null);
  }
  return { draft, update, clear: store.clear };
}

const flowDraft = z.object({
  base: z.number().int(),
  definition: FlowSketch.extend({ title: z.string(), description: z.string().optional(), workstream: z.string().optional() }),
});

export function loadFlowDraft(id: string) {
  const value = parse(read(draftKey("flow", id)));
  const result = flowDraft.safeParse(value);
  if (!result.success && result.error.issues.some((issue) => issue.code !== "too_big" && issue.code !== "too_small" && issue.code !== "invalid_format")) return null;
  return value as { base: number; definition: FlowDefinition };
}

export function saveFlowDraft(id: string, base: number, definition: FlowDefinition) {
  write(draftKey("flow", id), JSON.stringify({ base, definition }));
}

export function clearFlowDraft(id: string, saved?: FlowDefinition) {
  if (saved && JSON.stringify(loadFlowDraft(id)?.definition) !== JSON.stringify(saved)) return;
  write(draftKey("flow", id), null);
}
