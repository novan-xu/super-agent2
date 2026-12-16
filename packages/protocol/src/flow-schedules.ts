import { type FlowDefinition, type FlowNode, type FlowTrigger, isBrainFlow } from "./flows.js";
import { RepositoryName } from "./repositories.js";
import { type ScheduleFields, type ScheduleRecurrence } from "./schedules.js";

export const scheduleNodes = { trigger: "when", step: "instruction", output: "topic" } as const;

export function triggerOfRecurrence(recurrence: ScheduleRecurrence): FlowTrigger {
  if ("cron" in recurrence) return { type: "cron", cron: recurrence.cron };
  if ("at" in recurrence) return { type: "once", at: recurrence.at };
  return { type: "service", source: recurrence.trigger };
}

export function recurrenceOfTrigger(trigger: FlowTrigger): ScheduleRecurrence | undefined {
  if (trigger.type === "cron") return { cron: trigger.cron };
  if (trigger.type === "once") return { at: trigger.at };
  if (trigger.type === "service") return { trigger: trigger.source };
  return undefined;
}

export function scheduleDefinition(fields: ScheduleFields): FlowDefinition {
  const trigger = triggerOfRecurrence(fields.recurrence);
  const definition: FlowDefinition = {
    title: fields.title,
    graph: {
      nodes: [
        { id: scheduleNodes.trigger, kind: "trigger", title: trigger.type === "cron" ? trigger.cron : trigger.type === "once" ? "一次性触发" : trigger.type === "service" ? trigger.source : "手动触发", trigger },
        {
          id: scheduleNodes.step, kind: "agent", title: fields.title, prompt: fields.instruction, executor: "brain", inputs: [], outputs: [{ name: "answer", kind: "text" }],
          ...(fields.machine === undefined ? {} : { machine: fields.machine }),
        },
        { id: scheduleNodes.output, kind: "output", title: "流程对话", destination: { type: "topic" }, inputs: [{ name: "answer", kind: "text" }] },
      ],
      edges: [{ from: { node: scheduleNodes.step, port: "answer" }, to: { node: scheduleNodes.output, port: "answer" } }],
    },
  };
  if (fields.lark) {
    definition.graph.nodes.push({ id: "lark", kind: "output", title: "发到 Lark", destination: { type: "lark", ...fields.lark }, inputs: [{ name: "answer", kind: "text" }] });
    definition.graph.edges.push({ from: { node: scheduleNodes.step, port: "answer" }, to: { node: "lark", port: "answer" } });
  }
  return definition;
}

export function scheduleOfDefinition(definition: FlowDefinition, project: string | null): ScheduleFields | undefined {
  if (!isBrainFlow(definition.graph)) return undefined;
  const step = definition.graph.nodes.find((node): node is Extract<FlowNode, { kind: "agent" }> => node.kind === "agent" && node.executor === "brain");
  const trigger = definition.graph.nodes.find((node): node is Extract<FlowNode, { kind: "trigger" }> => node.kind === "trigger");
  const recurrence = trigger === undefined ? undefined : recurrenceOfTrigger(trigger.trigger);
  if (step === undefined || recurrence === undefined) return undefined;
  const output = definition.graph.nodes.find((node) => node.kind === "output" && node.destination.type === "lark");
  const repository = project !== null && RepositoryName.safeParse(project).success ? project : undefined;
  return {
    title: definition.title,
    ...(output?.kind === "output" && output.destination.type === "lark" ? { lark: { title: output.destination.title, channel: output.destination.channel } } : {}),
    instruction: step.prompt.slice(0, 12_000),
    ...(repository === undefined ? {} : { repository }),
    ...(step.machine === undefined ? {} : { machine: step.machine }),
    recurrence,
  };
}
