export { toolSummary } from "@super-agent2/protocol";

export function toolName(name: string): string {
  const parts = name.split("__");
  return parts.length >= 3 && parts[0] === "mcp" ? parts.slice(2).join("__") : name;
}
