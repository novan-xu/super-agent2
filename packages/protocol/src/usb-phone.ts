import { z } from "zod";
import type { FlowDefinition } from "./flows.js";
import type { ModuleBundle } from "./modules.js";
import type { Ticket } from "./tickets.js";

export const UsbPhone = z.object({
  serial: z.string().min(1).max(256),
  model: z.string().max(256).nullable(),
  state: z.enum(["device", "unauthorized", "offline"]),
});
export type UsbPhone = z.infer<typeof UsbPhone>;

export function attachedPhone(report: { platform: string; phones?: UsbPhone[] | undefined } | null | undefined): UsbPhone | undefined {
  return report?.platform === "android" ? undefined : report?.phones?.find((phone) => phone.state === "device");
}

export function needsPhone(ticket: Pick<Ticket, "platform" | "phone">): boolean {
  return ticket.platform !== "android" && ticket.phone === true;
}

export const noPhoneReason = "No machine reports the phone attached over USB";
export const detachedReason = (machine: string) => `The phone is not attached to ${machine}`;
export const phoneBusyPrefix = "The phone is in use by ticket ";

export function mentionsPhone(...texts: (string | null | undefined)[]): boolean {
  return texts.some((text) => {
    if (!text) return false;
    const adb = /\badb\b/i.test(text);
    const usb = /\b(?:over|via|through|using) USB\b|\bUSB[- ](?:attached|connected)\b|(?:通过|使用)\s*USB/i.test(text);
    const phone = /\b(?:phone|android)\b|手机|安卓/i.test(text);
    return (usb && (phone || adb)) || (adb && (phone || /\badb\s+(?:install|push|pull|shell|logcat|devices|reboot|forward|reverse|uninstall)\b/i.test(text)));
  });
}

export function flowUsesPhone(definition: FlowDefinition, inputs: Record<string, string>, modules: readonly ModuleBundle[]): boolean {
  return definition.graph.nodes.some((node) => {
    if (node.kind === "agent") return node.requirements?.some((item) => item.toLowerCase() === "phone") || mentionsPhone(node.prompt, node.title, node.description);
    return node.kind === "module" && mentionsPhone(JSON.stringify(node.parameters));
  }) || mentionsPhone(...Object.values(inputs)) || modules.some(({ manifest, files }) =>
    manifest.node.kind === "agent" && mentionsPhone(files[manifest.node.prompt]));
}
