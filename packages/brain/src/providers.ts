import type { Provider } from "@super-agent2/protocol";
import type { Clock } from "@super-agent2/programs";

export interface Unavailability {
  readonly reason: string;
  readonly until: number | null;
}

export interface ProviderChoice {
  order(): Provider[];
  setOrder(order: readonly Provider[]): boolean;
  skippedUntil(provider: Provider): number | null;
  candidates(): Provider[];
  next(): Provider | undefined;
  recovery(): number | null;
  markUnavailable(provider: Provider, reason: string, until: number | null): void;
  markAvailable(provider: Provider): void;
  reasons(): ReadonlyMap<Provider, Unavailability>;
}

export function createProviderChoice(initial: readonly Provider[], clock: Clock): ProviderChoice {
  const unavailable = new Map<Provider, Unavailability>();
  let order: readonly Provider[] = [...initial];
  const skippedUntil = (provider: Provider): number | null => {
    const until = unavailable.get(provider)?.until ?? null;
    return until !== null && until > clock.now() ? until : null;
  };
  const candidates = () => order.filter((provider) => skippedUntil(provider) === null);
  const soonest = () => order
    .flatMap((provider) => {
      const until = skippedUntil(provider);
      return until === null ? [] : [{ provider, until }];
    })
    .sort((a, b) => a.until - b.until)[0];
  return {
    order: () => [...order],
    setOrder: (next) => {
      const unique = next.filter((provider, index) => next.indexOf(provider) === index);
      if (unique.length === 0 || (unique.length === order.length && unique.every((provider, index) => order[index] === provider))) {
        return false;
      }
      order = unique;
      return true;
    },
    skippedUntil,
    candidates,
    next: () => candidates()[0] ?? soonest()?.provider,
    recovery: () => soonest()?.until ?? null,
    markUnavailable: (provider, reason, until) => {
      unavailable.set(provider, { reason, until: until ?? skippedUntil(provider) });
    },
    markAvailable: (provider) => {
      unavailable.delete(provider);
    },
    reasons: () => unavailable,
  };
}
