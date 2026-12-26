import { requestDrain, requestReopen } from "./drain.js";

const socket = process.env.BRAIN_CONTROL_SOCKET;
const argument = process.argv[2] ?? "";

try {
  if (!socket) throw new Error("BRAIN_CONTROL_SOCKET is not set");
  if (argument === "resume") {
    await requestReopen(socket);
  } else if (/^\d+$/.test(argument)) {
    const { turns, remaining } = await requestDrain(socket, Number(argument) * 1000);
    process.stdout.write(`turns=${turns} remaining=${remaining}\n`);
  } else {
    throw new Error("usage: drain-cli.js <seconds> | resume");
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
