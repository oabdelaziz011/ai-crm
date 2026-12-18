import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { escapeEmailHtml, renderAuthEmail } from "./auth-email-templates.js";

describe("auth email templates", () => {
  it("renders English verification mail with CTA, login URL, expiry, and escaped HTML", () => {
    const rendered = renderAuthEmail({
      kind: "verification",
      language: "en",
      recipientName: "<script>alert(1)</script>",
      actionUrl: "http://localhost:5180/auth/callback?type=verification&token=abc",
      loginUrl: "http://localhost:5180/login",
      expiresInHours: 1,
    });
    assert.equal(rendered.language, "en");
    assert.match(rendered.subject, /Confirm your email/);
    assert.match(rendered.text, /expires in 1 hour/);
    assert.match(rendered.text, /Sign-in link: http:\/\/localhost:5180\/login/);
    assert.match(rendered.html, /dir="ltr"/);
    assert.match(rendered.html, /Confirm email address/);
    assert.match(rendered.html, /After confirming, sign in here/);
    assert.doesNotMatch(rendered.html, /<script>/);
    assert.match(rendered.html, /&lt;script&gt;/);
    assert.equal(rendered.ctaUrl, "http://localhost:5180/auth/callback?type=verification&token=abc");
  });

  it("renders Arabic verification mail with login URL", () => {
    const rendered = renderAuthEmail({
      kind: "verification",
      language: "ar",
      actionUrl: "http://localhost:5180/auth/callback?type=verification&token=abc",
      loginUrl: "http://localhost:5180/login",
    });
    assert.equal(rendered.language, "ar");
    assert.match(rendered.html, /dir="rtl"/);
    assert.match(rendered.text, /رابط تسجيل الدخول: http:\/\/localhost:5180\/login/);
  });

  it("renders Arabic password-reset mail in RTL without mixed English body copy", () => {
    const rendered = renderAuthEmail({
      kind: "password_reset",
      language: "ar",
      actionUrl: "http://localhost:5180/auth/callback?type=password_reset&token=abc",
    });
    assert.equal(rendered.language, "ar");
    assert.match(rendered.html, /dir="rtl"/);
    assert.match(rendered.subject, /إعادة تعيين/);
    assert.doesNotMatch(rendered.text, /Reset your password/);
    assert.match(rendered.text, /إعادة تعيين كلمة المرور/);
  });

  it("escapes dynamic HTML values", () => {
    assert.equal(escapeEmailHtml(`A&B<"'>`), "A&amp;B&lt;&quot;&#39;&gt;");
  });

  it("includes the inviting company name when it is supplied", () => {
    const rendered = renderAuthEmail({
      kind: "invitation",
      language: "en",
      recipientName: "Lina",
      companyName: "North Clinic",
      actionUrl: "http://localhost:5180/auth/callback?type=invitation&token=abc",
      expiresInHours: 1,
    });
    assert.equal(rendered.subject, "You are invited to join North Clinic on ValueOR");
    assert.match(rendered.text, /North Clinic invited you/);
    assert.match(rendered.html, /Accept invitation/);
  });
});
