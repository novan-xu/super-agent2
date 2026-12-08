export interface HeavyJobs {
  run<T>(signal: AbortSignal | undefined, body: () => Promise<T>): Promise<T>;
  setLimit(limit: number): void;
  running(): number;
  waiting(): number;
}

export function createHeavyJobs(initial = 1): HeavyJobs {
  let limit = Math.max(1, initial);
  let running = 0;
  const queue: (() => void)[] = [];

  const admit = () => {
    while (running < limit && queue.length > 0) {
      running++;
      queue.shift()!();
    }
  };

  const acquire = (signal: AbortSignal | undefined) => new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(new Error("The job was cancelled while waiting for its turn")); return; }
    const turn = () => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    };
    const cancel = () => {
      const index = queue.indexOf(turn);
      if (index >= 0) queue.splice(index, 1);
      reject(new Error("The job was cancelled while waiting for its turn"));
    };
    signal?.addEventListener("abort", cancel, { once: true });
    queue.push(turn);
    admit();
  });

  return {
    run: async (signal, body) => {
      await acquire(signal);
      try {
        return await body();
      } finally {
        running--;
        admit();
      }
    },
    setLimit: (next) => {
      limit = Math.max(1, Math.floor(next));
      admit();
    },
    running: () => running,
    waiting: () => queue.length,
  };
}
