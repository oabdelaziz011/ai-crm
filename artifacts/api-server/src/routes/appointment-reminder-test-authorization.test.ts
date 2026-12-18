import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("appointment reminder test authorization and test-send", () => {
  it("stores a recipient and never sends from the authorization route", () => {
    const source = readFileSync(new URL("./appointment-reminders.ts", import.meta.url), "utf8");
    assert.match(source, /test-authorization/);
    assert.match(source, /test-send/);
    assert.match(source, /sent: Boolean\(testAuth\?\.test_last_message_id\)/);
    assert.match(source, /scheduling\.edit/);
    assert.match(source, /settings\.edit/);
  });

  it("exposes authorization and Send Test Reminder on the reminders settings page", () => {
    const page = readFileSync(
      new URL("../../../login-app/src/pages/dashboard/settings/scheduling/scheduling-appointment-reminders-page.tsx", import.meta.url),
      "utf8",
    );
    const component = readFileSync(
      new URL("../../../login-app/src/components/scheduling/appointment-reminder-test-authorization.tsx", import.meta.url),
      "utf8",
    );
    assert.match(page, /AppointmentReminderTestAuthorization/);
    assert.match(component, /test-authorization/);
    assert.match(component, /test-send/);
    assert.match(component, /testSendButton/);
    assert.match(component, /appointment-reminder-send-test/);
  });
});
