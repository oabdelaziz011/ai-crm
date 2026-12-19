import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeEmployeeJobTitleSuggestions } from "./employee-job-titles.ts";

describe("employee job title suggestions", () => {
  it("keeps the owner title and adds catalog titles for a new company", () => {
    const titles = mergeEmployeeJobTitleSuggestions(["Owner"], "ar");
    assert.equal(titles.includes("Owner"), true);
    assert.equal(titles.includes("مهندس ضمان جودة أول"), true);
    assert.equal(titles.length > 1, true);
  });

  it("does not duplicate a title that already exists on an employee", () => {
    const titles = mergeEmployeeJobTitleSuggestions(["senior qa engineer"], "en");
    const matches = titles.filter((title) => title.toLowerCase() === "senior qa engineer");
    assert.equal(matches.length, 1);
    assert.equal(matches[0], "senior qa engineer");
  });
});
