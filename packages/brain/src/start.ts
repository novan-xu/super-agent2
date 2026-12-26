import { readFileSync } from "node:fs";
import { brainToolsPath, type Provider, providers } from "@super-agent2/protocol";
import { type Brain, createBrain } from "./brain.js";
import { createDrain, serveDrain } from "./drain.js";
import type { Clock } from "@super-agent2/programs";
import { type BrainConfig, loadBrainConfig } from "./config.js";
import { createHubLink, type HubLink } from "./link.js";
import type { ProgramAdapter } from "@super-agent2/programs";
import { claudeEnvironment, programAdapter, programDefinitions, systemProber, type Prober } from "@super-agent2/programs";
import { prepareProgramDirectory, startProgramUpdates, systemProgramUpdateSteps } from "./program-update.js";
import { join, delimiter } from "node:path";
import { prepareWorkspace } from "./workspace.js";

export interface RunningBrain {
  readonly brain: Brain;
  readonly link: HubLink;
  close(): Promise<void>;
}

export async function discoverBrainModels(
  brain: Pick<Brain, "setModels">, config: BrainConfig, available: readonly Provider[], probeFor: (provider: Provider) => Prober, report: (line: string) => void,
): Promise<void> {
  const definitions = programDefinitions({});
  const programs = { gpt: "codex", claude: "claude", deepseek: "dsh" };
  for (const provider of available) {
    const definition = definitions.find(({ id }) => id === programs[provider]);
    if (!definition) continue;
    try {
      const prober = probeFor(provider);
      const command = config.providers[provider].program;
      const models = definition.models ? await definition.models(prober, prober.find(command) ?? command) : [...(definition.configured ?? [])];
      if (models.length) brain.setModels(provider, models);
    } catch {
      report(`Could not refresh ${provider} models, keeping the previous choices.`);
    }
  }
}

export function startBrain(config: BrainConfig, environment: Readonly<Record<string, string | undefined>>, clock: Clock, report: (line: string) => void, available: readonly Provider[] = providers): RunningBrain {
  const token = readFileSync(config.tokenFile, "utf8").trim();
  prepareWorkspace(config.workspace);
  const programDir = environment.BRAIN_PROGRAM_DIR;
  if (programDir !== undefined) void prepareProgramDirectory(programDir, report);
  const programEnvironment = programDir === undefined ? environment : { ...environment, PATH: `${join(programDir, "bin")}${delimiter}${environment.PATH ?? ""}` };
  const adapters = new Map<BrainConfig["order"][number], ProgramAdapter>(
    available.map((provider) => [provider, programAdapter(provider, { ...config.providers[provider], environment: programEnvironment, clock })]),
  );
  const link = createHubLink({ hubUrl: config.hubUrl, token, report });
  const brain = createBrain({
    adapters,
    order: config.order,
    transport: link,
    clock,
    tools: { url: new URL(brainToolsPath, config.hubUrl).toString(), token },
    workspace: config.workspace,
    attachments: config.attachments,
    maximumOpen: config.maximumOpen,
    idleMilliseconds: config.idleMilliseconds,
    seedSoftShare: config.seedSoftShare,
    inputCapacity: config.inputCapacity,
  });
  const probeFor = (provider: Provider) => systemProber({
    environment: provider === "claude" ? claudeEnvironment(programEnvironment, null) : programEnvironment,
    cwd: config.workspace, limitMilliseconds: 30_000,
  });
  let probing = false;
  let closed = false;
  const refresh = () => {
    if (closed || probing) return;
    probing = true;
    void discoverBrainModels(brain, config, available, probeFor, report).finally(() => { probing = false; });
  };
  refresh();
  const timer = setInterval(refresh, 60 * 60 * 1000);
  timer.unref();
  const stopUpdates = programDir === undefined ? () => undefined : startProgramUpdates(systemProgramUpdateSteps(programDir), report, refresh);
  link.bind({ receive: (message) => brain.receive(message), running: () => brain.running(), status: () => brain.status() });
  link.connect();
  const socket = environment.BRAIN_CONTROL_SOCKET;
  const drain = createDrain({ brain, link, report });
  const control = socket ? serveDrain(socket, drain, report) : undefined;
  return {
    brain,
    link,
    close: async () => {
      closed = true;
      clearInterval(timer);
      stopUpdates();
      drain.close();
      await control?.close();
      await link.close();
      await brain.close();
    },
  };
}

export function startFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  clock: Clock,
  report: (line: string) => void,
  available?: readonly Provider[],
): RunningBrain | undefined {
  const loaded = loadBrainConfig(environment);
  if (!loaded.ok) {
    report("The brain cannot start because its configuration is invalid:");
    for (const problem of loaded.problems) {
      report(`  ${problem}`);
    }
    return undefined;
  }
  return startBrain(loaded.config, environment, clock, report, available);
}
