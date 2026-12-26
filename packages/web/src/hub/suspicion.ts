const listeners = new Set<() => void>();

export function suspectSession(): void {
  for (const listener of listeners) listener();
}

export function onSuspectSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
