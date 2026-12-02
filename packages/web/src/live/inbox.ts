export interface InboxCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

function quoted(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function inboxTestCommand(origin: string, { clientId, clientSecret }: InboxCredentials): string {
  return [
    "curl",
    "-H", quoted(`CF-Access-Client-Id: ${clientId}`),
    "-H", quoted(`CF-Access-Client-Secret: ${clientSecret}`),
    "-H", quoted("Content-Type: application/json"),
    "-d", quoted(JSON.stringify({ text: "hi" })),
    quoted(`${origin}/inbox/message`),
  ].join(" ");
}
