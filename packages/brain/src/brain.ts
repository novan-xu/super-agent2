import { randomUUID } from "node:crypto";
import { initialInputCapacity, isNativeImage, isPrivateAppToolEvent, readingBudget } from "@super-agent2/protocol";
import type { BrainChoice, ProgramModel, BrainInput, BrainMessage, BrainProviders, HistoryItem, HubToBrain, Prepared, Provider, RunningTurn } from "@super-agent2/protocol";
import type { Clock } from "@super-agent2/programs";
import type { ProgramAdapter, ProgramEvent, ProgramHandle } from "@super-agent2/programs";
import type { Schedule } from "./link.js";
import { continuationPrompt, defaultAttachmentsFolder, promptImages, turnPrompt } from "./prompt.js";
import { defaultSoftShare, topicPrompt } from "./seed.js";
import { createProviderChoice, type ProviderChoice } from "./providers.js";

export interface PrepareCall {
  readonly conversation: string;
  readonly provider: Provider;
  readonly exclude: readonly string[];
  readonly images?: readonly string[];
  readonly fresh: boolean;
  readonly seed?: boolean;
  readonly steer?: boolean;
  readonly continuing?: boolean;
}

export interface BrainTransport {
  send(message: BrainMessage): void;
  prepare(call: PrepareCall): Promise<Prepared>;
}

export interface BrainOptions {
  readonly adapters: ReadonlyMap<Provider, ProgramAdapter>;
  readonly order: readonly Provider[];
  readonly transport: BrainTransport;
  readonly clock: Clock;
  readonly tools: { readonly url: string; readonly token: string };
  readonly workspace: string;
  readonly attachments?: string;
  readonly maximumOpen?: number;
  readonly idleMilliseconds?: number;
  readonly schedule?: Schedule;
  readonly seedSoftShare?: number;
  readonly inputCapacity?: Readonly<Record<Provider, number>>;
  readonly newId?: () => string;
}

export interface Brain {
  receive(message: HubToBrain): void;
  running(): RunningTurn[];
  status(): BrainProviders;
  setModels(provider: Provider, models: ProgramModel[]): void;
  readonly providers: ProviderChoice;
  maintenance(action: () => Promise<void>): Promise<void>;
  settled(): Promise<void>;
  close(): Promise<void>;
}

type Mode = "fresh" | "continue";

interface Attempt {
  readonly turn: TurnRun;
  readonly token: number;
  readonly provider: Provider;
  readonly mode: Mode;
  readonly freshSession: boolean;
  checkClassification?: boolean;
  usage?: Extract<ProgramEvent, { type: "usage" }>;
}

interface Live {
  readonly provider: Provider;
  readonly turn: string;
  readonly handle: ProgramHandle;
  readonly privateCalls: Set<string>;
  readonly mailReview: boolean;
  capacity?: number;
  session: string | null;
  attempt: Attempt | undefined;
  closed: boolean;
}

interface Hold {
  until: number;
  readonly failed: Set<Provider>;
  retry?: BrainChoice;
  nudged?: boolean;
}

interface TurnRun {
  readonly id: string;
  readonly inputs: BrainInput[];
  readonly tried: Set<Provider>;
  readonly withdrawing: Set<string>;
  provider: Provider;
  requested: BrainChoice;
  chosen: BrainChoice | undefined;
  readonly arrived: number;
  produced: boolean;
  held: Hold | undefined;
  model: string;
  selection: number;
  tokens: number;
  classificationReminded?: boolean;
  current: Attempt | undefined;
  started: boolean;
  interrupting: boolean;
  cancelInterruptDeadline?: () => void;
}

interface State {
  readonly id: string;
  live: Live | undefined;
  turn: TurnRun | undefined;
  readonly queue: BrainInput[];
  readonly handled: Set<string>;
  chain: Promise<void>;
  used: number;
  idleAt: number;
  arrived: number;
  retiring: Promise<void> | undefined;
  steering: boolean;
  steeringInput: string | undefined;
  pause: { merge: string; acknowledged: boolean } | undefined;
}

export const defaultIdleMilliseconds = 2 * 60 * 60 * 1000;

function imageIds(inputs: readonly BrainInput[]): string[] {
  return inputs.flatMap(({ attachments, quote }) => {
    const quoted = quote?.item?.kind === "owner" ? quote.item.attachments : quote?.attachments ?? [];
    return [...attachments, ...quoted].filter((file) => isNativeImage(file.mediaType)).map((file) => file.id);
  });
}

function sameChoice(a: BrainChoice | undefined, b: BrainChoice | undefined): boolean {
  return a?.provider === b?.provider && a?.model === b?.model && a?.effort === b?.effort;
}

const isolated = (input: BrainInput | undefined) => input?.scheduleRun !== undefined || input?.mailReview === true;

const idleSchedule: Schedule = (callback, milliseconds) => {
  const timer = setTimeout(callback, Math.min(milliseconds, 2 ** 31 - 1));
  timer.unref();
  return () => clearTimeout(timer);
};

function lastOwner(history: readonly HistoryItem[]): Pick<BrainInput, "attachments">[] {
  const owner = history.findLast((item) => item.kind === "owner");
  return owner?.kind === "owner" ? [owner] : [];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createBrain(options: BrainOptions): Brain {
  let extraMcp: import("@super-agent2/protocol").ExtraMcpServer[] = [];
  const { transport, adapters } = options;
  const newId = options.newId ?? randomUUID;
  const maximumOpen = options.maximumOpen ?? 4;
  const attachments = options.attachments ?? defaultAttachmentsFolder;
  const schedule = options.schedule ?? idleSchedule;
  const idleMilliseconds = options.idleMilliseconds ?? defaultIdleMilliseconds;
  const softShare = options.seedSoftShare ?? defaultSoftShare;
  const inputCapacity = options.inputCapacity ?? initialInputCapacity;
  const learnedCapacity = new Map<Provider, Map<string, number>>();
  const capacityOf = (turn: TurnRun) => learnedCapacity.get(turn.provider)?.get(turn.model) ?? inputCapacity[turn.provider];
  const states = new Map<string, State>();
  let selections = 0;
  const choice = createProviderChoice(options.order.filter((provider) => adapters.has(provider)), options.clock);
  const adapterOf = (provider: Provider): ProgramAdapter => {
    const adapter = adapters.get(provider);
    if (adapter === undefined) {
      throw new Error(`No program is configured for ${provider}`);
    }
    return adapter;
  };

  const catalogs = new Map<Provider, ProgramModel[]>();
  const defaults = new Map<Provider, BrainChoice>();
  const defaultChoice = (provider: Provider): BrainChoice => {
    const { model, effort } = adapterOf(provider);
    return defaults.get(provider) ?? { provider, model, effort };
  };
  const mailProviders = () => choice.candidates().filter((provider) => provider !== "deepseek" && choice.reasons().get(provider)?.until !== null);
  const model = (): string | null => {
    let latest: TurnRun | undefined;
    for (const { turn } of states.values()) {
      if (turn !== undefined && turn.held === undefined && (latest === undefined || turn.selection > latest.selection)) latest = turn;
    }
    const next = latest === undefined ? choice.next() : undefined;
    return (latest?.model ?? (next === undefined ? undefined : defaultChoice(next).model))?.trim() || null;
  };
  const status = (): BrainProviders => ({
    type: "providers",
    order: choice.order(),
    model: model(),
    providers: choice.order().flatMap((provider) => {
      const adapter = adapters.get(provider);
      if (adapter === undefined) {
        return [];
      }
      const until = choice.skippedUntil(provider);
      const failed = choice.reasons().get(provider)?.until === null;
      const models = catalogs.get(provider);
      const capacities = learnedCapacity.get(provider);
      return [{
        ...defaultChoice(provider), inputCapacity: inputCapacity[provider],
        ...(capacities === undefined ? {} : { modelCapacities: Object.fromEntries(capacities) }),
        ...(models === undefined ? {} : { models }),
        available: until === null, until, ...(failed ? { failed: true as const } : {}),
      }];
    }),
  });
  let told = JSON.stringify(status());
  const tell = () => {
    const current = status();
    const key = JSON.stringify(current);
    if (key !== told) {
      told = key;
      transport.send(current);
    }
  };
  const providers: ProviderChoice = {
    ...choice,
    setOrder: (order) => {
      const changed = choice.setOrder(order.filter((provider) => adapters.has(provider)));
      tell();
      if (changed) pump();
      return changed;
    },
    markUnavailable: (provider, reason, until) => {
      choice.markUnavailable(provider, reason, until);
      tell();
    },
    markAvailable: (provider) => {
      choice.markAvailable(provider);
      let released = false;
      for (const { turn } of states.values()) {
        released = turn?.held?.failed.delete(provider) === true || released;
      }
      tell();
      if (released) pump();
    },
  };
  const merged = new Map<string, string>();
  const work = new Set<Promise<void>>();
  let uses = 0;
  let arrivals = 0;
  let cancelIdle: (() => void) | undefined;
  let closing = false;
  let maintenance: { action: () => Promise<void>; done: () => void } | undefined;
  let maintaining = false;

  const track = (promise: Promise<void>) => {
    const tracked = promise.catch(() => undefined).finally(() => work.delete(tracked));
    work.add(tracked);
  };

  const stateOf = (id: string): State => {
    let state = states.get(id);
    if (state === undefined) {
      state = { id, live: undefined, turn: undefined, queue: [], handled: new Set(), chain: Promise.resolve(), used: 0, idleAt: 0, arrived: 0, retiring: undefined, steering: false, steeringInput: undefined, pause: undefined };
      states.set(id, state);
    }
    return state;
  };

  const dropLive = (state: State) => {
    const live = state.live;
    if (live === undefined) {
      return state.retiring;
    }
    live.closed = true;
    live.attempt = undefined;
    state.live = undefined;
    const retiring = Promise.resolve().then(() => live.handle.close()).catch(() => undefined).then(() => {
      state.retiring = undefined;
      pump();
    });
    state.retiring = retiring;
    track(retiring);
    return retiring;
  };

  const idle = (state: State) => state.live !== undefined && state.turn === undefined && state.queue.length === 0 && !state.steering;
  const working = (state: State) => state.turn !== undefined && state.turn.held === undefined;
  const occupiesSlot = (state: State) => state.live !== undefined || working(state) || state.retiring !== undefined;

  const finishTurn = (state: State, turn: TurnRun, outcome: "completed" | "interrupted" | "failed", reason: string | null, applied = false) => {
    if (state.turn !== turn) {
      return;
    }
    turn.cancelInterruptDeadline?.();
    turn.current = undefined;
    if (state.live !== undefined) {
      state.live.attempt = undefined;
    }
    state.turn = undefined;
    state.used = ++uses;
    state.idleAt = options.clock.now();
    const mailReview = turn.inputs[0]?.mailReview === true;
    transport.send({ type: "turn.finished", conversation: state.id, turn: turn.id, outcome, reason: mailReview ? null : reason, applied: applied && !mailReview });
    if (mailReview) dropLive(state);
    tell();
    if (turn.withdrawing.size > 0) {
      dropLive(state);
      for (const input of turn.withdrawing) {
        transport.send({ type: "input.withdrawn", conversation: state.id, input });
      }
    }
    pump();
  };

  const nextProvider = (turn: TurnRun): Provider | undefined =>
    (turn.inputs[0]?.mailReview === true ? mailProviders() : providers.candidates()).find((provider) => !turn.tried.has(provider));

  const unavailableSummary = (): string =>
    providers
      .order()
      .map((provider) => {
        const reason = providers.reasons().get(provider)?.reason;
        return reason === undefined ? undefined : `${provider}: ${reason}`;
      })
      .filter((line) => line !== undefined)
      .join("; ");

  const sendWaiting = (state: State, turn: TurnRun, until: number | null) => {
    transport.send({ type: "turn.waiting", conversation: state.id, turn: turn.id, until });
  };

  const take = (state: State, turn: TurnRun, input: BrainInput, memoryRevision?: number) => {
    turn.inputs.push(input);
    transport.send({
      type: "input.taken", conversation: state.id, turn: turn.id, input: input.id,
      ...(memoryRevision === undefined ? {} : { memoryRevision }),
    });
  };

  const gather = (state: State, turn: TurnRun): BrainInput | undefined => {
    if (isolated(turn.inputs[0])) return undefined;
    let latest: BrainInput | undefined;
    for (let input = state.queue[0]; input !== undefined && !isolated(input); input = state.queue[0]) {
      state.queue.shift();
      take(state, turn, input);
      if (input.source === "owner") latest = input;
    }
    return latest;
  };

  const nudge = (turn: TurnRun, held: Hold, latest: BrainInput | undefined) => {
    if (latest === undefined) return;
    if (!sameChoice(turn.chosen, latest.brainChoice)) {
      turn.chosen = latest.brainChoice;
      if (latest.brainChoice !== undefined && adapters.has(latest.brainChoice.provider)) held.retry = latest.brainChoice;
    }
    if (choice.candidates().length > 0) held.nudged = true;
  };

  const hold = (state: State, turn: TurnRun, until: number) => {
    const held: Hold = { until, failed: new Set(choice.order()) };
    turn.held = held;
    turn.current = undefined;
    turn.started = false;
    void dropLive(state);
    sendWaiting(state, turn, until);
    const latest = gather(state, turn);
    tell();
    return { held, latest };
  };

  const released = ({ until, failed, retry, nudged }: Hold) =>
    retry !== undefined || nudged === true || options.clock.now() >= until || choice.candidates().some((provider) => !failed.has(provider));

  const resume = (state: State, turn: TurnRun, held: Hold): boolean => {
    const wanted = held.retry ?? turn.chosen;
    const candidates = choice.candidates();
    const provider = held.retry?.provider ?? (wanted !== undefined && candidates.includes(wanted.provider) ? wanted.provider : candidates[0]);
    if (provider === undefined) {
      held.nudged = false;
      held.until = choice.recovery() ?? held.until;
      sendWaiting(state, turn, held.until);
      return false;
    }
    const from = turn.provider;
    turn.held = undefined;
    turn.tried.clear();
    turn.requested = wanted?.provider === provider ? wanted : defaultChoice(provider);
    turn.model = turn.requested.model;
    turn.selection = ++selections;
    sendWaiting(state, turn, null);
    if (from !== provider) {
      transport.send({
        type: "provider.changed", conversation: state.id, turn: turn.id, from, to: provider, model: turn.model,
        reason: providers.reasons().get(from)?.reason ?? "Provider unavailable",
      });
    }
    track(run(state, turn, provider, turn.produced ? "continue" : "fresh", false));
    tell();
    return true;
  };

  const switchProvider = (state: State, attempt: Attempt, reason: string) => {
    const { turn } = attempt;
    dropLive(state);
    if (turn.interrupting) {
      finishTurn(state, turn, "interrupted", null);
      return;
    }
    const next = nextProvider(turn);
    if (next === undefined) {
      const until = turn.inputs[0]?.mailReview === true ? null : choice.recovery();
      if (until === null) {
        finishTurn(state, turn, "failed", unavailableSummary() || reason);
      } else if (state.pause !== undefined) {
        finishTurn(state, turn, "interrupted", null);
      } else {
        const { held, latest } = hold(state, turn, until);
        nudge(turn, held, latest);
        pump();
      }
      return;
    }
    turn.requested = defaultChoice(next);
    turn.model = turn.requested.model;
    turn.selection = ++selections;
    transport.send({
      type: "provider.changed",
      conversation: state.id,
      turn: turn.id,
      from: attempt.provider,
      to: next,
      model: turn.model,
      reason: turn.inputs[0]?.mailReview === true ? "Mail review provider unavailable." : reason,
    });
    track(run(state, turn, next, "continue", false));
    tell();
  };

  const finishOrRemind = async (state: State, live: Live, attempt: Attempt) => {
    const { turn, provider } = attempt;
    try {
      const prepared = await transport.prepare({ conversation: state.id, provider, exclude: [], fresh: false, steer: true });
      if (closing || turn.current !== attempt || state.live !== live) return;
      if (!turn.interrupting && prepared.classificationPrompt !== undefined) {
        turn.classificationReminded = true;
        const next: Attempt = { turn, provider, token: ++turn.tokens, mode: attempt.mode, freshSession: attempt.freshSession };
        live.attempt = next;
        turn.current = next;
        transport.send({ type: "usage.attempt", conversation: state.id, turn: turn.id, attempt: next.token, provider, model: turn.model, seed: null });
        live.handle.start(prepared.classificationPrompt);
      } else {
        finishTurn(state, turn, turn.interrupting ? "interrupted" : "completed", null, true);
      }
    } catch (error) {
      finishTurn(state, turn, "failed", messageOf(error));
    }
  };

  const onEvent = (state: State, live: Live, event: ProgramEvent) => {
    if (live.closed) {
      return;
    }
    if (event.type === "session") {
      live.session = event.session;
      if (!live.mailReview) transport.send({ type: "session", conversation: state.id, provider: live.provider, session: event.session });
      return;
    }
    const attempt = live.attempt;
    if (attempt === undefined || state.turn !== attempt.turn || attempt.turn.current !== attempt) {
      if (event.type === "failed" || event.type === "unavailable") {
        if (event.type === "unavailable") {
          providers.markUnavailable(live.provider, event.reason, event.until);
        }
        dropLive(state);
      }
      return;
    }
    const { turn } = attempt;
    if (event.type === "capacity") {
      live.capacity = event.tokens;
      const capacities = learnedCapacity.get(live.provider) ?? new Map<string, number>();
      capacities.set(turn.requested.model, event.tokens);
      capacities.set(turn.model, event.tokens);
      learnedCapacity.set(live.provider, capacities);
      tell();
      return;
    }
    if (live.mailReview && (event.type === "text" || event.type.startsWith("tool."))) return;
    if (event.type === "text" || event.type === "tool.started") turn.produced = true;
    const prefix = `${attempt.token}.`;
    switch (event.type) {
      case "usage": {
        const previous = attempt.usage;
        const add = (a: number | null, b: number | null) => a === null ? b : b === null ? a : a + b;
        const usage = attempt.provider === "gpt" || previous === undefined ? event : {
          ...event, input: add(previous.input, event.input), cacheRead: add(previous.cacheRead, event.cacheRead), cacheWrite: add(previous.cacheWrite, event.cacheWrite),
          output: add(previous.output, event.output), reasoning: add(previous.reasoning, event.reasoning), costUsd: add(previous.costUsd, event.costUsd),
        };
        attempt.usage = usage;
        transport.send({ ...usage, type: "usage.update", conversation: state.id, turn: turn.id, attempt: attempt.token, model: turn.model });
        return;
      }
      case "model":
        if (event.model.trim() !== "") {
          turn.model = event.model;
          if (live.capacity !== undefined) learnedCapacity.get(live.provider)?.set(turn.model, live.capacity);
          transport.send({ type: "usage.attempt", conversation: state.id, turn: turn.id, attempt: attempt.token, provider: attempt.provider, model: turn.model, seed: null });
          tell();
        }
        return;
      case "text":
        transport.send({ type: "text", conversation: state.id, turn: turn.id, block: prefix + event.block, delta: event.delta });
        return;
      case "tool.started":
        if (isPrivateAppToolEvent(event.name)) {
          live.privateCalls.add(event.call);
          return;
        }
        transport.send({
          type: "tool.started",
          conversation: state.id,
          turn: turn.id,
          call: prefix + event.call,
          name: event.name,
          input: event.input,
        });
        return;
      case "tool.output":
        if (live.privateCalls.has(event.call)) {
          return;
        }
        transport.send({ type: "tool.output", conversation: state.id, turn: turn.id, call: prefix + event.call, delta: event.delta });
        return;
      case "tool.finished":
        if (live.privateCalls.has(event.call)) {
          return;
        }
        transport.send({
          type: "tool.finished",
          conversation: state.id,
          turn: turn.id,
          call: prefix + event.call,
          output: event.output,
          ok: event.ok,
        });
        return;
      case "turn.finished":
        providers.markAvailable(attempt.provider);
        if (attempt.checkClassification && !turn.classificationReminded && !turn.interrupting && event.outcome === "completed") {
          attempt.checkClassification = false;
          track(finishOrRemind(state, live, attempt));
          return;
        }
        finishTurn(state, turn, turn.interrupting ? "interrupted" : event.outcome, null, event.applied ?? true);
        return;
      case "unavailable":
        providers.markUnavailable(attempt.provider, event.reason, event.until);
        switchProvider(state, attempt, event.reason);
        return;
      case "failed":
        if (event.lostSession && !attempt.freshSession) {
          dropLive(state);
          track(run(state, turn, attempt.provider, attempt.mode, true));
          return;
        }
        providers.markUnavailable(attempt.provider, event.reason, null);
        switchProvider(state, attempt, event.reason);
        return;
    }
  };

  const openLive = (state: State, turn: TurnRun, provider: Provider, session: string | null, unclassified: boolean): Live => {
    const adapter = adapterOf(provider);
    const mailReview = turn.inputs[0]?.mailReview === true;
    let live: Live | undefined;
    const handle = adapter.open(
      {
        selection: { model: turn.requested.model, effort: turn.requested.effort },
        session: mailReview ? null : session,
        toolset: mailReview ? "mail" : unclassified ? "classification" : "brain",
        tools: { url: options.tools.url, token: options.tools.token, conversation: state.id, turn: turn.id },
        extraMcp: mailReview || unclassified ? [] : extraMcp,
        workspace: options.workspace,
      },
      (event) => {
        if (live !== undefined) {
          onEvent(state, live, event);
        }
      },
    );
    live = { provider, turn: turn.id, handle, privateCalls: new Set(), mailReview, session, attempt: undefined, closed: false };
    return live;
  };

  const preparePrompt = (state: State, turn: TurnRun, inputs: readonly BrainInput[], prepared: Prepared, continuing = false) =>
    topicPrompt({
      conversation: state.id, inputs, prepared, provider: turn.provider, capacity: capacityOf(turn),
      softShare, attachments, continuing,
    });

  const steerQueued = async (state: State) => {
    const live = state.live;
    const turn = state.turn;
    if (live === undefined || turn === undefined || isolated(turn.inputs[0])
      || live.attempt !== turn.current || !turn.started || state.steering || state.pause !== undefined) {
      return;
    }
    state.steering = true;
    try {
      while (state.queue.length > 0 && state.turn === turn && state.live === live && !turn.interrupting && state.pause === undefined) {
        const input = state.queue[0];
        if (input === undefined || isolated(input) || !sameChoice(turn.chosen, input.brainChoice)) {
          return;
        }
        const prepared = await transport.prepare({ conversation: state.id, provider: live.provider, images: imageIds([input]), exclude: [], fresh: false, steer: true });
        if (state.turn !== turn || state.live !== live || turn.interrupting || state.pause !== undefined) {
          return;
        }
        if (state.queue[0] !== input) {
          continue;
        }
        const prompt = preparePrompt(state, turn, [input], { ...prepared, history: [] });
        state.steeringInput = input.id;
        const result = await live.handle.steer(prompt.text, prompt.images);
        state.steeringInput = undefined;
        if (result !== "steered" || state.turn !== turn || state.live !== live || turn.interrupting) {
          return;
        }
        state.queue.shift();
        take(state, turn, input, prepared.memoryRevision);
      }
    } catch {
      return;
    } finally {
      state.steering = false;
      state.steeringInput = undefined;
      pump();
    }
  };

  const run = async (state: State, turn: TurnRun, provider: Provider, mode: Mode, freshSession: boolean): Promise<void> => {
    turn.tokens += 1;
    const attempt: Attempt = { turn, token: turn.tokens, provider, mode, freshSession };
    turn.current = attempt;
    transport.send({ type: "usage.attempt", conversation: state.id, turn: turn.id, attempt: attempt.token, provider, model: turn.requested.model, seed: null });
    turn.provider = provider;
    turn.tried.add(provider);
    const call: PrepareCall = {
      conversation: state.id,
      provider,
      images: imageIds(turn.inputs),
      exclude: turn.inputs.flatMap((input) => input.quote === undefined ? [input.entry ?? input.id] : [input.entry ?? input.id, input.quote.id]),
      fresh: freshSession,
      seed: state.live?.provider !== provider || freshSession || mode === "continue",
      continuing: mode === "continue",
    };
    const active = () => !closing && state.turn === turn && turn.current === attempt;
    let prepared: Prepared;
    try {
      prepared = await transport.prepare(call);
      if (
        active() && !turn.interrupting && prepared.board !== undefined && prepared.seed === undefined
        && (state.live?.provider !== provider || state.live.session !== prepared.session)
      ) {
        prepared = await transport.prepare({ ...call, seed: true });
      }
    } catch (error) {
      if (active()) {
        finishTurn(state, turn, "failed", messageOf(error));
      }
      return;
    }
    if (!active()) {
      return;
    }
    if (turn.interrupting) {
      finishTurn(state, turn, "interrupted", null);
      return;
    }
    let live = state.live;
    if (live !== undefined && (
      live.turn !== turn.id || live.provider !== provider || freshSession || (prepared.board !== undefined && live.session !== prepared.session)
    )) {
      dropLive(state);
      live = undefined;
    }
    if (state.retiring !== undefined) {
      await state.retiring;
      if (!active()) {
        return;
      }
      if (turn.interrupting) {
        finishTurn(state, turn, "interrupted", null);
        return;
      }
    }

    let prompt: { text: string; images: import("@super-agent2/programs").PromptImage[]; estimates?: Record<string, number> };
    try {
      if (turn.inputs[0]?.mailReview === true) {
        prompt = { text: turnPrompt([], turn.inputs, prepared.memory, attachments), images: [] };
      } else if (prepared.board !== undefined || prepared.seed !== undefined || prepared.previews !== undefined || prepared.automaticTitle === true || turn.inputs.some((input) => input.quote !== undefined || input.routing !== undefined || input.needsRepository === true)) {
        prompt = preparePrompt(state, turn, turn.inputs, prepared, mode === "continue");
      } else if (mode === "fresh") {
        prompt = { text: turnPrompt(prepared.history, turn.inputs, prepared.memory, attachments, readingBudget(provider, capacityOf(turn)).history), images: promptImages(turn.inputs, attachments) };
      } else {
        prompt = { text: continuationPrompt(prepared.history, prepared.memory, attachments, readingBudget(provider, capacityOf(turn)).history), images: promptImages(lastOwner(prepared.history), attachments) };
      }
    } catch (error) {
      finishTurn(state, turn, "failed", messageOf(error));
      return;
    }
    try {
      if (live === undefined) {
        live = openLive(state, turn, provider, freshSession ? null : prepared.session, prepared.classificationPrompt !== undefined);
        state.live = live;
      }
      live.attempt = attempt;
      transport.send({ type: "usage.attempt", conversation: state.id, turn: turn.id, attempt: attempt.token, provider, model: turn.model, seed: (freshSession || prepared.session === null) ? (prompt.estimates ?? null) : null });
      turn.started = true;
      attempt.checkClassification = prepared.classificationPrompt !== undefined;
      const words = prepared.classificationPrompt === undefined ? prompt.text : `${prepared.classificationPrompt}\n\n${prompt.text}`;
      live.handle.start(words, prompt.images);
    } catch (error) {
      providers.markUnavailable(provider, messageOf(error), null);
      switchProvider(state, attempt, messageOf(error));
      return;
    }
    await steerQueued(state);
  };

  const startTurn = (state: State, provider: Provider, until: number | null) => {
    const first = state.queue[0];
    const preferred = first?.mailReview ? undefined : first?.brainChoice;
    const requested = preferred?.provider === provider ? preferred : defaultChoice(provider);
    const scheduled = state.queue.findIndex((input) => isolated(input) || !sameChoice(first?.brainChoice, input.brainChoice));
    const turn: TurnRun = {
      id: newId(),
      inputs: state.queue.splice(0, scheduled < 0 ? state.queue.length : Math.max(1, scheduled)),
      tried: new Set(),
      withdrawing: new Set(),
      provider,
      requested,
      chosen: first?.brainChoice,
      arrived: state.arrived,
      produced: false,
      held: undefined,
      model: requested.model,
      selection: ++selections,
      tokens: 0,
      current: undefined,
      started: false,
      interrupting: false,
    };
    state.turn = turn;
    transport.send({
      type: "turn.started",
      conversation: state.id,
      turn: turn.id,
      provider,
      model: turn.model,
      inputs: turn.inputs.map((input) => input.id),
    });
    if (until !== null) {
      const { latest } = hold(state, turn, until);
      if (latest !== undefined) turn.chosen = latest.brainChoice;
      return;
    }
    if (preferred !== undefined && preferred.provider !== provider) {
      turn.tried.add(preferred.provider);
      transport.send({
        type: "provider.changed", conversation: state.id, turn: turn.id, from: preferred.provider, to: provider,
        model: turn.model, reason: providers.reasons().get(preferred.provider)?.reason ?? "Provider unavailable",
      });
    }
    tell();
    track(run(state, turn, provider, "fresh", false));
  };

  const accept = async (state: State, input: BrainInput) => {
    if (merged.has(state.id) || state.handled.has(input.id)) {
      return;
    }
    state.handled.add(input.id);
    if (state.queue.length === 0) {
      state.arrived = ++arrivals;
    }
    state.queue.push(input);
    if (state.turn === undefined) {
      pump();
      return;
    }
    if (state.turn.held !== undefined) {
      nudge(state.turn, state.turn.held, gather(state, state.turn));
      pump();
      return;
    }
    await steerQueued(state);
  };

  const interrupt = (state: State, cause: "owner" | "withdraw") => {
    const turn = state.turn;
    if (turn === undefined) return;
    const forceStop = (reason: string | null = null) => {
      if (state.turn !== turn) return;
      dropLive(state);
      finishTurn(state, turn, "interrupted", reason);
    };
    if (turn.interrupting) {
      if (cause === "owner") forceStop();
      return;
    }
    turn.interrupting = true;
    const live = state.live;
    if (live?.attempt?.turn !== turn) {
      finishTurn(state, turn, "interrupted", null);
      return;
    }
    turn.cancelInterruptDeadline = schedule(forceStop, 20_000);
    try {
      live.handle.interrupt();
    } catch (error) {
      forceStop(messageOf(error));
    }
  };

  const withdrawInput = (state: State, input: string) => {
    const queued = state.queue.findIndex((item) => item.id === input);
    if (queued !== -1) {
      state.queue.splice(queued, 1);
    }
    state.handled.add(input);
    const turn = state.turn;
    if (turn !== undefined && (turn.inputs.some((item) => item.id === input) || state.steeringInput === input)) {
      turn.withdrawing.add(input);
      transport.send({ type: "input.withdrawing", conversation: state.id, turn: turn.id, input });
      interrupt(state, "withdraw");
    } else {
      transport.send({ type: "input.withdrawn", conversation: state.id, input });
      pump();
    }
  };

  const applyGates = (message: Extract<HubToBrain, { type: "topic.gates" }>) => {
    const pending = new Map<string, string>();
    for (const { merge, source, destination } of message.pending) {
      pending.set(source, merge);
      pending.set(destination, merge);
      stateOf(source);
      stateOf(destination);
    }
    const reset = (source: string, destination: string) => {
      for (const id of [source, destination]) {
        const state = states.get(id);
        if (state !== undefined) {
          state.queue.splice(0);
          state.handled.clear();
          dropLive(state);
        }
      }
    };
    const sources = new Set(message.merged.map(({ source }) => source));
    for (const [source, destination] of merged) {
      if (sources.has(source)) continue;
      merged.delete(source);
      reset(source, destination);
    }
    for (const { source, destination } of message.merged) {
      if (merged.has(source)) continue;
      merged.set(source, destination);
      reset(source, destination);
    }
    for (const state of states.values()) {
      const merge = pending.get(state.id);
      state.pause = merge === undefined ? undefined : { merge, acknowledged: false };
    }
    for (const state of states.values()) {
      if (state.turn?.held !== undefined && (state.pause !== undefined || merged.has(state.id))) {
        finishTurn(state, state.turn, "interrupted", null);
      }
    }
    pump();
  };

  const tryMaintenance = () => {
    if (closing || maintaining || maintenance === undefined || [...states.values()].some(working)) {
      return;
    }
    const task = maintenance;
    maintenance = undefined;
    maintaining = true;
    for (const state of states.values()) {
      dropLive(state);
    }
    track((async () => {
      try {
        await Promise.all([...work]);
        await task.action();
      } finally {
        maintaining = false;
        task.done();
        pump();
      }
    })());
  };

  const pump = () => {
    cancelIdle?.();
    cancelIdle = undefined;
    if (closing || maintaining) {
      return;
    }
    for (const state of states.values()) {
      const pause = state.pause;
      if (pause === undefined || pause.acknowledged || state.turn !== undefined || state.steering || state.retiring !== undefined) {
        continue;
      }
      if (state.live !== undefined) {
        dropLive(state);
      } else {
        pause.acknowledged = true;
        transport.send({ type: "topic.paused", conversation: state.id, merge: pause.merge });
      }
    }
    if (maintenance !== undefined) {
      tryMaintenance();
      return;
    }
    const now = options.clock.now();
    for (const state of states.values()) {
      if (idle(state) && now - state.idleAt >= idleMilliseconds) {
        dropLive(state);
      }
    }
    const arrivedOf = (state: State) => state.turn?.arrived ?? state.arrived;
    const ready = [...states.values()]
      .filter((state) => (state.turn === undefined ? state.queue.length > 0 : state.turn.held !== undefined && released(state.turn.held))
        && state.retiring === undefined && !state.steering && state.pause === undefined && !merged.has(state.id))
      .sort((a, b) => arrivedOf(a) - arrivedOf(b));
    let open = [...states.values()].filter(occupiesSlot).length;
    for (const state of ready) {
      const turn = state.turn;
      const first = state.queue[0];
      const preferred = first?.brainChoice?.provider;
      const mailReview = turn === undefined && first?.mailReview === true;
      const provider = mailReview ? mailProviders()[0]
        : preferred !== undefined && choice.candidates().includes(preferred) ? preferred : choice.next();
      const until = turn === undefined && !mailReview && choice.candidates().length === 0 ? choice.recovery() : null;
      if (turn === undefined && provider === undefined) continue;
      if (until !== null || state.live !== undefined || open < maximumOpen) {
        const taken = state.live === undefined && until === null ? 1 : 0;
        if (turn?.held !== undefined) {
          if (resume(state, turn, turn.held)) open += taken;
        } else if (provider !== undefined) {
          open += taken;
          startTurn(state, provider, until);
        }
      } else if (![...states.values()].some((candidate) => candidate.retiring !== undefined && !working(candidate))) {
        const oldest = [...states.values()].filter((candidate) =>
          candidate.live !== undefined && candidate.turn === undefined && !candidate.steering
          && (candidate.queue.length === 0 || candidate.arrived > arrivedOf(state)),
        ).sort((a, b) => a.used - b.used)[0];
        if (oldest !== undefined) {
          dropLive(oldest);
          break;
        }
      }
    }
    const idleAt = Math.min(...[...states.values()].filter(idle).map((state) => state.idleAt));
    const mailRetry = ready.some((state) => state.queue[0]?.mailReview === true && state.turn === undefined)
      ? Math.min(...choice.order().flatMap((provider) => {
        const until = choice.skippedUntil(provider);
        return provider !== "deepseek" && until !== null ? [until] : [];
      })) : Infinity;
    const resumeAt = Math.min(...[...states.values()].flatMap(({ turn }) => turn?.held !== undefined && turn.held.until > now ? [turn.held.until] : []));
    const wake = Math.min(idleAt + idleMilliseconds, mailRetry, resumeAt);
    if (Number.isFinite(wake)) {
      cancelIdle = schedule(pump, Math.max(0, wake - now));
    }
  };

  return {
    providers,
    maintenance: (action) => new Promise<void>((done) => {
      if (closing || maintenance !== undefined || maintaining) {
        done();
        return;
      }
      maintenance = { action, done };
      pump();
    }),
    status,
    setModels: (provider, models) => {
      catalogs.set(provider, models);
      if (!closing) tell();
    },
    receive: (message) => {
      if (closing) {
        return;
      }
      if (message.type === "hello") {
        extraMcp = message.extraMcp ?? [];
        for (const state of states.values()) {
          if (state.turn?.held !== undefined) sendWaiting(state, state.turn, state.turn.held.until);
        }
        return;
      }
      if (message.type === "defaults") {
        defaults.clear();
        for (const selection of message.defaults) defaults.set(selection.provider, selection);
        tell();
        return;
      }
      if (message.type === "order") {
        providers.setOrder(message.order);
        return;
      }
      if (message.type === "input") {
        const state = stateOf(message.conversation);
        const next = state.chain.then(() => accept(state, message.input));
        state.chain = next.catch(() => undefined);
        track(next);
        return;
      }
      if (message.type === "input.withdraw") {
        withdrawInput(stateOf(message.conversation), message.input);
        return;
      }
      if (message.type === "topic.gates") {
        applyGates(message);
        return;
      }
      if (message.type === "turn.retry") {
        const turn = states.get(message.conversation)?.turn;
        if (turn?.held !== undefined && adapters.has(message.choice.provider)) {
          turn.chosen = message.choice;
          turn.held.retry = message.choice;
          pump();
        }
        return;
      }
      if (message.type === "interrupt") {
        const state = states.get(message.conversation);
        if (state !== undefined) {
          interrupt(state, "owner");
        }
      }
    },
    running: () =>
      [...states.values()].flatMap((state) => (state.turn === undefined ? [] : [{ conversation: state.id, turn: state.turn.id }])),
    settled: async () => {
      while (work.size > 0) {
        await Promise.all([...work]);
      }
    },
    close: async () => {
      closing = true;
      cancelIdle?.();
      maintenance?.done();
      maintenance = undefined;
      for (const state of states.values()) {
        state.turn?.cancelInterruptDeadline?.();
        dropLive(state);
      }
      while (work.size > 0) {
        await Promise.all([...work]);
      }
    },
  };
}
