import { z } from "zod";
import { flowPromptLimit, LarkSettings } from "./flows.js";
import { ConversationId, MessageId } from "./conversations.js";
import { ProjectName, RepositoryName } from "./repositories.js";
import { TicketId, TicketState } from "./tickets.js";
import { WorkSourceName } from "./work-sources.js";

export { WorkSourceName };

export const ScheduleId = z.uuid();
export const ScheduleRecurrence = z.union([
  z.strictObject({ cron: z.string().trim().max(100).regex(/^[0-9*,/-]+(?: +[0-9*,/-]+){4}$/) }),
  z.strictObject({ at: z.number().int().positive().max(8_640_000_000_000_000) }),
  z.strictObject({ trigger: WorkSourceName }),
]);
export type ScheduleRecurrence = z.infer<typeof ScheduleRecurrence>;

export const ScheduleFields = z.strictObject({
  title: z.string().trim().min(1).max(120),
  instruction: z.string().trim().min(1).max(flowPromptLimit),
  repository: RepositoryName.optional(),
  machine: z.string().trim().min(1).max(100).optional(),
  lark: LarkSettings.optional(),
  recurrence: ScheduleRecurrence,
});
export type ScheduleFields = z.infer<typeof ScheduleFields>;

export const ScheduleState = z.enum(["active", "paused", "completed"]);
export const ScheduleRunState = z.enum(["queued", "running", "completed", "skipped", "failed", "interrupted", "cancelled"]);

export const ScheduleRun = z.object({
  id: ScheduleId,
  dueAt: z.number().int(),
  at: z.number().int(),
  state: ScheduleRunState,
  topic: ConversationId,
  entry: MessageId,
  tickets: z.array(z.object({ id: TicketId, title: z.string(), light: z.boolean(), state: TicketState })),
});
export type ScheduleRun = z.infer<typeof ScheduleRun>;

export const Schedule = ScheduleFields.extend({
  id: ScheduleId,
  topic: ConversationId,
  topicRepository: ProjectName.nullable(),
  state: ScheduleState,
  nextAt: z.number().int().nullable(),
  confirmedAt: z.number().int(),
  revision: z.number().int().positive(),
  lastRun: ScheduleRun.nullable(),
});
export type Schedule = z.infer<typeof Schedule>;

export const ScheduleProposal = z.object({
  id: ScheduleId,
  fields: ScheduleFields,
  topic: ConversationId,
  topicRepository: ProjectName.nullable(),
  target: ScheduleId.nullable(),
  targetRevision: z.number().int().positive().nullable(),
  createdAt: z.number().int(),
});
export type ScheduleProposal = z.infer<typeof ScheduleProposal>;

export const ScheduleList = z.object({ timeZone: z.string(), schedules: z.array(Schedule), proposals: z.array(ScheduleProposal) });
export type ScheduleList = z.infer<typeof ScheduleList>;

export const SchedulesUpdate = z.object({ type: z.literal("schedules.changed"), pending: z.number().int().nonnegative() });
export type SchedulesUpdate = z.infer<typeof SchedulesUpdate>;

export const ScheduleHistory = z.object({ runs: z.array(ScheduleRun) });
export type ScheduleHistory = z.infer<typeof ScheduleHistory>;

export const ScheduleAction = z.enum(["pause", "resume", "delete"]);
export type ScheduleAction = z.infer<typeof ScheduleAction>;

export const ScheduleSave = z.strictObject({ fields: ScheduleFields, revision: z.number().int().positive().optional() });
export const ScheduleProposalAction = z.enum(["confirm", "discard"]);
export const ScheduleProposalConfirm = z.strictObject({ fields: ScheduleFields.optional() });
