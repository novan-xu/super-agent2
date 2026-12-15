import { comment, type Finding, Positions } from "./finding.js";

export function findPythonComments(text: string): Finding[] {
  const found: Finding[] = [];
  const positions = new Positions(text);
  let quote = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote) {
      if (char === "\\") index++;
      else if (text.startsWith(quote, index)) {
        index += quote.length - 1;
        quote = "";
      }
    } else if (char === "'" || char === '"') {
      quote = text.startsWith(char.repeat(3), index) ? char.repeat(3) : char;
      index += quote.length - 1;
    } else if (char === "#") {
      const { line, column } = positions.at(index);
      found.push(comment(line, column));
      index = text.indexOf("\n", index);
      if (index < 0) break;
    }
  }
  return found;
}
