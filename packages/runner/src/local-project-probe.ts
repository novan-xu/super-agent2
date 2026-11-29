import { accessSync, constants, opendirSync, statSync } from "node:fs";

const codes = { "not-found": 2, "not-directory": 3, "not-readable": 4, "not-writable": 5 } as const;

function check(path: string | undefined): keyof typeof codes | undefined {
  let isDirectory: boolean;
  try {
    if (path === undefined) return "not-found";
    isDirectory = statSync(path).isDirectory();
  } catch {
    return "not-found";
  }
  if (!isDirectory) return "not-directory";
  try {
    const directory = opendirSync(path);
    try {
      directory.readSync();
    } finally {
      directory.closeSync();
    }
  } catch {
    return "not-readable";
  }
  try {
    accessSync(path, constants.W_OK);
  } catch {
    return "not-writable";
  }
  return undefined;
}

const problem = check(process.argv[2]);
process.exitCode = problem === undefined ? 0 : codes[problem];
