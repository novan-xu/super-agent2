import { expect, it } from "vitest";
import { inboxTestCommand } from "./inbox.js";

it("builds a test command that quotes the credentials for the shell", () => {
  expect(inboxTestCommand("https://hub.example", { clientId: "id'1", clientSecret: "secret" })).toBe(
    "curl -H 'CF-Access-Client-Id: id'\\''1' -H 'CF-Access-Client-Secret: secret' -H 'Content-Type: application/json' -d '{\"text\":\"hi\"}' 'https://hub.example/inbox/message'",
  );
});
