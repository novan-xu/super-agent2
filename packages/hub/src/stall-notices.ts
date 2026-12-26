import type { HubDatabase } from "./database.js";

export function createStallNotices({ connection }: HubDatabase) {
  const find = connection.prepare("SELECT 1 FROM stall_notices WHERE key = ?");
  const insert = connection.prepare("INSERT OR IGNORE INTO stall_notices (key) VALUES (?)");
  const remove = connection.prepare("DELETE FROM stall_notices WHERE substr(key, 1, length(?)) = ?");
  return {
    sent: (key: string) => find.get(key) !== undefined,
    mark: (key: string) => void insert.run(key),
    forget: (prefix: string) => void remove.run(prefix, prefix),
  };
}
