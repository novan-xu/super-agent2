const terminalEscapes = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const failureLine = /^\s*(?:FAIL\s|FAILED\s|not ok\s|--- FAIL:|[×✗✘✖●]\s)|\s\.\.\. FAILED$/;

function failureNames(text: string, room: number): string[] {
  const names = new Set<string>();
  for (const line of text.split("\n")) {
    const plain = line.replace(terminalEscapes, "").trimEnd();
    if (failureLine.test(plain)) names.add(plain.slice(0, 300));
  }
  const kept: string[] = [];
  let used = 0;
  for (const name of names) {
    used += name.length + 1;
    if (used > room) break;
    kept.push(name);
  }
  return kept.length < names.size ? [...kept, `(and ${names.size - kept.length} more)`] : kept;
}

function endOf(text: string, length: number): string {
  const from = Math.max(0, text.length - length);
  const line = text.indexOf("\n", from - 1);
  return text.slice(line >= 0 && line - from < 1_000 ? line + 1 : from);
}

export function failureExcerpt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const headerRoom = 250;
  if (limit <= headerRoom * 2) return text.slice(text.length - limit);
  const room = Math.floor(limit / 4);
  const shortened = endOf(text, limit - room - headerRoom);
  const names = failureNames(text.slice(0, text.length - shortened.length), room);
  if (names.length === 0) {
    const end = endOf(text, limit - headerRoom);
    return `[the first ${text.length - end.length} of ${text.length} characters are cut; this is the end, where the failure is]\n${end}`;
  }
  return [
    `[${text.length - shortened.length} of ${text.length} characters are cut; these lines of the cut part name a failure]`,
    ...names,
    "[this is the end of the log]",
    shortened,
  ].join("\n");
}
