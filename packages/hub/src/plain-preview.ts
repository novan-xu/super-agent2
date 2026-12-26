const previewLength = 240;
const held = /\u0000(\d+)\u0000/gu;

function plainLine(line: string): string {
  if (/^\s{0,3}(?:`{3,}|~{3,})/u.test(line) || /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|=+\s*)$/u.test(line)) return "";
  if (line.includes("|") && /^[\s|:-]*-{3,}[\s|:-]*$/u.test(line)) return "";
  const block = line
    .replace(/^(?:\s{0,3}>\s?)+/u, "")
    .replace(/^\s{0,3}#{1,6}\s+/u, "")
    .replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/u, "");
  return /^\s*\|.*\|\s*$/u.test(block) ? block.replace(/(?<!\\)\|/gu, " ") : block;
}

export function plainPreview(markdown: string): string {
  const kept: string[] = [];
  const keep = (text: string) => `\u0000${kept.push(text) - 1}\u0000`;
  const inline = markdown
    .replaceAll("\u0000", "")
    .split("\n")
    .map(plainLine)
    .join("\n")
    .replace(/(?<![\\`])(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/gu, (_, __, code: string) => keep(code))
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~<])/gu, (_, mark: string) => keep(mark))
    .replace(/!?\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\](?:\((?:[^()\n]|\([^()\n]*\))*\)|\[[^\]\n]*\])/gu, "$1")
    .replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gu, "$1")
    .replace(/(?:https?:\/\/|www\.)[^\s<>()*`]+/gu, (url) => keep(url))
    .replace(/\*\*(?=\S)([^\n]*?\S)\*\*/gu, "$1")
    .replace(/(?<![\p{L}\p{N}_])__(?=\S)([^\n]*?\S)__(?![\p{L}\p{N}_])/gu, "$1")
    .replace(/~~(?=\S)([^\n]*?\S)~~/gu, "$1")
    .replace(/(?<![A-Za-z0-9*/\\.])\*(?![\s*./])([^*\n]*?[^\s*/])\*(?![A-Za-z0-9*])/gu, "$1")
    .replace(/(?<![\p{L}\p{N}_/\\.])_(?![\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/gu, "$1");
  let plain = inline;
  while (plain.search(held) !== -1) plain = plain.replace(held, (_, index: string) => kept[Number(index)] ?? "");
  return Array.from(plain.replace(/\s+/gu, " ").trim()).slice(0, previewLength).join("");
}
