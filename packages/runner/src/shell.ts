export { killTree } from "@super-agent2/programs";

export function mergeEnvironment(
  base: Readonly<Record<string, string | undefined>>,
  added: Readonly<Record<string, string>>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined) {
      result[name] = value;
    }
  }
  for (const [name, value] of Object.entries(added)) {
    for (const existing of Object.keys(result)) {
      if (existing.toUpperCase() === name.toUpperCase()) {
        delete result[existing];
      }
    }
    result[name] = value;
  }
  return result;
}
