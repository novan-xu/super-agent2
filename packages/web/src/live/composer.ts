import { useMemo, useSyncExternalStore } from "react";
import { remoteName } from "../parts/app-path.js";
import { type ComposerDraft, loadComposerDraft, saveComposerDraft } from "./drafts.js";

const active = new Map<string, ReturnType<typeof composer>>();

function composer(key: string, address: string) {
  let draft = loadComposerDraft(key);
  const listeners = new Set<() => void>();
  let sending = false;
  let sentPrefix = "";

  function release() {
    if (!sending && !listeners.size) active.delete(address);
  }

  function update(patch: Partial<ComposerDraft>) {
    if (patch.text !== undefined && !patch.text.startsWith(sentPrefix)) sentPrefix = "";
    draft = { ...draft, ...patch };
    saveComposerDraft(key, draft);
    for (const listener of listeners) listener();
  }

  function begin() {
    const sent = draft;
    sentPrefix = sent.text;
    sending = true;
    update({});
    return (success: boolean) => {
      sending = false;
      const text = draft.text.slice(sentPrefix.length);
      sentPrefix = "";
      update(success ? {
        text, attempt: undefined, destination: undefined, brainChoice: undefined,
        quote: draft.quote?.id === sent.quote?.id ? undefined : draft.quote,
      } : {});
      release();
    };
  }

  const store = {
    subscribe(listener: () => void) {
      active.set(address, store);
      listeners.add(listener);
      return () => { listeners.delete(listener); release(); };
    },
    snapshot: () => draft,
    sending: () => sending,
    update, begin,
  };
  return store;
}

export function useComposerDraft(key: string) {
  const store = useMemo(() => {
    const address = JSON.stringify([remoteName(), key]);
    const value = active.get(address) ?? composer(key, address);
    if (typeof window !== "undefined") active.set(address, value);
    return value;
  }, [key]);
  const draft = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return { draft, sending: store.sending(), update: store.update, begin: store.begin };
}
