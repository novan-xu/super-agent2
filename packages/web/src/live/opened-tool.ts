import type { ServerMessage, ToolEntry, Turn } from "@super-agent2/protocol";

export function receiveTool(tool: ToolEntry | null, message: ServerMessage): ToolEntry | null {
  if (tool === null) return null;
  const ended = (turns: readonly Turn[]) => turns.some((turn) => turn.id === tool.turn && turn.state !== "running");
  switch (message.type) {
    case "tool":
      return message.entry.id === tool.id ? message.entry : tool;
    case "delta":
      return message.entry === tool.id && message.field === "output" && tool.summary !== true
        ? { ...tool, output: tool.output + message.text } : tool;
    case "turn":
      return ended([message.turn]) ? null : tool;
    case "topic.detail":
    case "stream.page":
      return ended(message.turns) ? null : tool;
    default:
      return tool;
  }
}
