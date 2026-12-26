export interface BackgroundWork {
  readonly ended: Promise<void>;
  abandon(): void;
}

export interface BackgroundJobs {
  readonly ownTurn: boolean;
  add(id: string): void;
  remove(id: string): boolean;
  ids(): readonly string[];
  beginOwnTurn(): void;
  endOwnTurn(): void;
  expectOwnTurn(): void;
  current(): BackgroundWork | null;
  clear(): void;
}

export function backgroundJobs(ownTurnGrace = 30_000): BackgroundJobs {
  const running = new Set<string>();
  const abandoned = new Set<string>();
  let own = false;
  let expected: NodeJS.Timeout | undefined;
  let waiting: (() => void)[] = [];
  const busy = () => own || expected !== undefined || [...running].some((id) => !abandoned.has(id));
  const settle = () => {
    if (busy()) return;
    for (const resolve of waiting.splice(0)) resolve();
  };
  const forget = () => {
    clearTimeout(expected);
    expected = undefined;
  };
  return {
    get ownTurn() {
      return own;
    },
    add: (id) => {
      running.add(id);
    },
    remove: (id) => {
      const known = running.delete(id);
      abandoned.delete(id);
      settle();
      return known;
    },
    ids: () => [...running],
    beginOwnTurn: () => {
      forget();
      own = true;
    },
    endOwnTurn: () => {
      own = false;
      settle();
    },
    expectOwnTurn: () => {
      if (own) return;
      forget();
      expected = setTimeout(() => {
        expected = undefined;
        settle();
      }, ownTurnGrace);
      expected.unref();
    },
    current: () => busy() ? {
      ended: new Promise<void>((resolve) => {
        waiting.push(resolve);
      }),
      abandon: () => {
        for (const id of running) abandoned.add(id);
        own = false;
        forget();
        settle();
      },
    } : null,
    clear: () => {
      running.clear();
      abandoned.clear();
      own = false;
      forget();
      settle();
    },
  };
}
