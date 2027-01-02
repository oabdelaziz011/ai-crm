import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConversationWindowManager } from "./conversation-window-manager.js";

describe("ConversationWindowManager", () => {
  it("sorts Date createdAt values without calling localeCompare on a Date", () => {
    const manager = new ConversationWindowManager();
    const result = manager.trim([
      {
        role: "assistant",
        content: "second",
        createdAt: new Date("2026-12-31T23:36:42.000Z"),
      },
      {
        role: "customer",
        content: "first",
        createdAt: new Date("2026-12-31T23:36:41.000Z"),
      },
    ]);

    assert.deepEqual(
      result.messages.map((message) => message.content),
      ["first", "second"],
    );
  });

  it("keeps ISO string ordering", () => {
    const manager = new ConversationWindowManager();
    const result = manager.trim([
      { role: "customer", content: "later", createdAt: "2026-12-31T23:36:42.000Z" },
      { role: "customer", content: "earlier", createdAt: "2026-12-31T23:30:54.000Z" },
    ]);

    assert.deepEqual(
      result.messages.map((message) => message.content),
      ["earlier", "later"],
    );
  });
});
