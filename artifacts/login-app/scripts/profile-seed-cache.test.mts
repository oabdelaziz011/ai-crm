/**
 * Auth bootstrap must not leave the personal profile cache without invite fields.
 * Run: pnpm --dir artifacts/login-app exec tsx scripts/profile-seed-cache.test.mts
 */
import assert from "node:assert/strict";
import { QueryClient } from "@tanstack/react-query";
import { MY_PROFILE_KEY } from "../src/hooks/use-my-profile";
import { seedMyProfileFromAuth } from "../src/lib/react-query/seed-auth-cache";
import type { MyProfile } from "../src/lib/types";

const qc = new QueryClient();

seedMyProfileFromAuth(
  qc,
  {
    id: "employee-1",
    company_id: "company-1",
    full_name: "موظف",
    is_super_admin: false,
    preferred_language: "ar",
    preferred_theme: "light",
    timezone: "Africa/Cairo",
    avatar_url: null,
  },
  { id: "company-1", name: "سوفتوير" },
  "employee-1",
);

const seeded = qc.getQueryData<MyProfile>(MY_PROFILE_KEY);
assert.equal(seeded?.full_name, "موظف");
assert.equal(seeded?.email, null);
assert.equal(seeded?.phone, null);
assert.equal(seeded?.job_title, null);
assert.equal(seeded?.department_id, null);
console.log("  ✓ auth seed omits invite fields");

const loaded: MyProfile = {
  ...(seeded as MyProfile),
  email: "employee@example.com",
  phone: "+201000000000",
  job_title: "Support Lead",
  department_id: "dept-1",
};
qc.setQueryData(MY_PROFILE_KEY, loaded);

seedMyProfileFromAuth(
  qc,
  {
    id: "employee-2",
    company_id: "company-1",
    full_name: "موظف آخر",
    is_super_admin: false,
    preferred_language: "ar",
    preferred_theme: "light",
    timezone: "Africa/Cairo",
    avatar_url: null,
  },
  { id: "company-1", name: "سوفتوير" },
  "employee-2",
);

const switched = qc.getQueryData<MyProfile>(MY_PROFILE_KEY);
assert.equal(switched?.id, "employee-2");
assert.equal(switched?.full_name, "موظف آخر");
assert.equal(switched?.email, null);
assert.equal(switched?.phone, null);
assert.equal(switched?.job_title, null);
assert.equal(switched?.department_id, null);
console.log("  ✓ switching users replaces the previous profile cache");

const source = await import("node:fs").then((fs) =>
  fs.readFileSync(new URL("../src/hooks/use-my-profile.ts", import.meta.url), "utf8"),
);
assert.match(source, /refetchOnMount:\s*"always"/);
assert.match(source, /staleTime:\s*0/);
console.log("  ✓ personal profile query refetches the full row");
