export function continueList(value: string, start: number, end: number) {
  const lineStart = start === 0 ? 0 : value.lastIndexOf("\n", start - 1) + 1;
  const nextLine = value.indexOf("\n", start);
  const lineEnd = nextLine === -1 ? value.length : nextLine;
  if (end > lineEnd) return undefined;
  const line = value.slice(lineStart, lineEnd);
  const marker = /^([ \t]*)([-+*]|(\d{1,9})([.)]))([ \t]+)/.exec(line);
  if (marker === null || start < lineStart + marker[0].length) return undefined;
  if (line.slice(marker[0].length).trim() === "") return { start: lineStart, end: lineEnd, text: "" };

  const [, indent, bullet, number, delimiter, space] = marker;
  const next = number === undefined ? bullet : String(Number(number) + 1).padStart(number.length, "0") + delimiter;
  return { start, end, text: `\n${indent}${next}${space}` };
}
