import { z } from "zod";

export const ProgramModel = z.object({
  id: z.string().min(1),
  efforts: z.array(z.string().min(1)),
});
export type ProgramModel = z.infer<typeof ProgramModel>;
