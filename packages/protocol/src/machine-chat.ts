import { z } from "zod";
import { Attachment, AttachmentId } from "./attachments.js";
import { InputTaken, TextDelta, ToolFinished, ToolOutput, ToolStarted, TurnFinished } from "./brain.js";
import { ConversationId, MachineEngine } from "./conversations.js";
import { ProjectName } from "./repositories.js";

const scope = { conversation: ConversationId, turn: z.uuid() };
export const MachineInput = z.object({
  ...scope, type: z.literal("machine.input"), input: z.string(), text: z.string(),
  attachments: z.array(Attachment), engine: MachineEngine, model: z.string(), effort: z.string(),
  session: z.string().nullable(), context: z.string(), summary: z.string(),
});
export type MachineInput = z.infer<typeof MachineInput>;

export const MachineRequest = z.discriminatedUnion("type", [
  MachineInput, z.object({ ...scope, type: z.literal("machine.interrupt") }),
  z.object({ ...scope, type: z.literal("machine.part"), id: AttachmentId, offset: z.int().nonnegative(), data: z.string().nullable() }),
]);
export type MachineRequest = z.infer<typeof MachineRequest>;

export const MachineHandoff = z.strictObject({ repository: ProjectName.optional(), text: z.string().trim().min(1).max(8000) });
export const MachineReply = z.object({
  type: z.literal("machine.event"),
  event: z.discriminatedUnion("type", [
    InputTaken, TextDelta, ToolStarted, ToolOutput, ToolFinished, TurnFinished,
    z.object({ ...scope, type: z.literal("session"), session: z.string().nullable() }),
    z.object({ ...scope, type: z.literal("fetch"), id: AttachmentId, offset: z.int().nonnegative() }),
    MachineHandoff.extend({ ...scope, type: z.literal("handoff") }),
  ]),
});
export type MachineReply = z.infer<typeof MachineReply>;
