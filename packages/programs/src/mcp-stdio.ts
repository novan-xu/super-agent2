import { appendFileSync } from "node:fs";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { isInitializeRequest, isJSONRPCRequest, isJSONRPCResultResponse, type RequestId } from "@modelcontextprotocol/sdk/types.js";

const namedSchemas = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);

const dataKeywords = new Set(["default", "const", "enum", "examples"]);

function usesLookaround(pattern: string): boolean {
  let inClass = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "\\") index += 1;
    else if (inClass) inClass = char !== "]";
    else if (char === "[") inClass = true;
    else if (/^\(\?<?[=!]/.test(pattern.slice(index, index + 4))) return true;
  }
  return false;
}

function dropLookaround(schema: unknown): boolean {
  if (typeof schema !== "object" || schema === null) return false;
  if (Array.isArray(schema)) return schema.map(dropLookaround).includes(true);
  const node = schema as Record<string, unknown>;
  let changed = false;
  for (const [key, value] of Object.entries(node)) {
    if (key === "pattern" && typeof value === "string" && usesLookaround(value)) {
      delete node[key];
      changed = true;
    } else if (namedSchemas.has(key) && typeof value === "object" && value !== null) {
      changed = Object.values(value).map(dropLookaround).includes(true) || changed;
    } else if (!dataKeywords.has(key)) {
      changed = dropLookaround(value) || changed;
    }
  }
  return changed;
}

function changedTools(tools: unknown): string[] {
  if (!Array.isArray(tools)) return [];
  return (tools as Record<string, unknown>[]).flatMap((tool) =>
    [dropLookaround(tool["inputSchema"]), dropLookaround(tool["outputSchema"])].includes(true) ? [String(tool["name"])] : [],
  );
}

async function bridge(): Promise<void> {
  const [, , url, variable, notes] = process.argv;
  const token = variable === undefined ? undefined : process.env[variable];
  if (url === undefined || !token) throw new Error("Missing MCP endpoint or token");

  const stdio = new StdioServerTransport();
  const http = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  let initialize: RequestId | undefined;
  const listings = new Set<RequestId>();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await Promise.all([stdio.close(), http.close()]);
  };
  process.stdin.once("end", () => void close());
  process.stdout.once("error", () => void close());

  http.onmessage = (message) => {
    if (initialize !== undefined && isJSONRPCResultResponse(message) && message.id === initialize) {
      const version = message.result["protocolVersion"];
      if (typeof version === "string") http.setProtocolVersion(version);
      initialize = undefined;
    }
    if (isJSONRPCResultResponse(message) && listings.delete(message.id)) {
      const changed = changedTools(message.result["tools"]);
      if (changed.length > 0 && notes !== undefined) {
        const note = `Removed patterns with lookaround, which Antigravity refuses, from the schemas of these tools: ${changed.join(", ")}`;
        try {
          appendFileSync(notes, `${note}\n`);
        } catch {
          console.error(note);
        }
      }
    }
    if (!closed) void stdio.send(message).catch(close);
  };
  stdio.onmessage = (message) => {
    if (isJSONRPCRequest(message) && isInitializeRequest(message)) initialize = message.id;
    if (isJSONRPCRequest(message) && message.method === "tools/list") listings.add(message.id);
    void http.send(message).catch(async () => {
      if (!closed && isJSONRPCRequest(message)) {
        await stdio.send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "The configured HTTP MCP server could not answer." } });
      }
    }).catch(close);
  };
  await http.start();
  await stdio.start();
}

await bridge().catch(() => {
  console.error("Could not start the HTTP MCP bridge.");
  process.exitCode = 1;
});
