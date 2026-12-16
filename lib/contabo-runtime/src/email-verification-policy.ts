export type EmailVerificationPolicy = {
  enabled: boolean;
  activatedAt: string | null;
  graceDays: number;
  enforcementState: "inactive" | "grace" | "enforced";
};

export type EmailVerificationAccess = {
  allowed: boolean;
  verificationRequired: boolean;
  graceEndsAt: string | null;
  reason: "verified" | "exempt" | "policy_inactive" | "legacy_grace" | "verification_required";
};

export function graceDaysFromEnv(raw: string | undefined): number {
  const parsed = Number(raw ?? "30");
  if (!Number.isFinite(parsed) || parsed < 1) return 30;
  return Math.floor(parsed);
}

export function policyEnabledFromEnv(raw: string | undefined): boolean {
  return String(raw ?? "").trim().toLowerCase() === "true";
}

export function graceEndsAt(activatedAt: string, graceDays: number): string {
  return new Date(Date.parse(activatedAt) + graceDays * 24 * 60 * 60 * 1000).toISOString();
}

export function evaluateEmailVerificationAccess(input: {
  policy: EmailVerificationPolicy;
  emailConfirmedAt: string | null;
  createdAt: string | null;
  verificationExempt: boolean;
  now?: number;
}): EmailVerificationAccess {
  const now = input.now ?? Date.now();
  if (input.emailConfirmedAt) {
    return { allowed: true, verificationRequired: false, graceEndsAt: null, reason: "verified" };
  }
  if (input.verificationExempt) {
    return { allowed: true, verificationRequired: false, graceEndsAt: null, reason: "exempt" };
  }
  if (!input.policy.enabled) {
    return { allowed: true, verificationRequired: true, graceEndsAt: null, reason: "policy_inactive" };
  }
  if (!input.policy.activatedAt) {
    return {
      allowed: false,
      verificationRequired: true,
      graceEndsAt: null,
      reason: "verification_required",
    };
  }

  const activatedAt = Date.parse(input.policy.activatedAt);
  const createdAt = input.createdAt ? Date.parse(input.createdAt) : Number.NaN;
  const legacy = !Number.isFinite(createdAt) || createdAt < activatedAt;
  const endsAt = graceEndsAt(input.policy.activatedAt, input.policy.graceDays);
  if (legacy && now < Date.parse(endsAt)) {
    return { allowed: true, verificationRequired: true, graceEndsAt: endsAt, reason: "legacy_grace" };
  }
  return {
    allowed: false,
    verificationRequired: true,
    graceEndsAt: legacy ? endsAt : null,
    reason: "verification_required",
  };
}
