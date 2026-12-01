export class ChannelPlatformError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChannelPlatformError";
  }
}

export class PermissionDeniedError extends ChannelPlatformError {
  constructor(permission: string) {
    super(`Permission denied: ${permission}`);
    this.name = "PermissionDeniedError";
  }
}

export class ValidationError extends ChannelPlatformError {
  readonly metaErrorCode?: number;
  readonly metaErrorSubcode?: number;

  constructor(
    message: string,
    options?: { metaErrorCode?: number; metaErrorSubcode?: number },
  ) {
    super(message);
    this.name = "ValidationError";
    this.metaErrorCode = options?.metaErrorCode;
    this.metaErrorSubcode = options?.metaErrorSubcode;
  }
}

export class ChannelAdapterNotFoundError extends ChannelPlatformError {
  constructor(channelKey: string) {
    super(`No channel adapter registered for key: ${channelKey}`);
    this.name = "ChannelAdapterNotFoundError";
  }
}

export class DuplicateInboundEventError extends ChannelPlatformError {
  constructor(idempotencyKey: string) {
    super(`Duplicate inbound event: ${idempotencyKey}`);
    this.name = "DuplicateInboundEventError";
  }
}

export class CompanyChannelNotFoundError extends ChannelPlatformError {
  constructor(companyChannelId: string) {
    super(`Company channel not found: ${companyChannelId}`);
    this.name = "CompanyChannelNotFoundError";
  }
}

export class DeliveryFailedError extends ChannelPlatformError {
  constructor(message: string) {
    super(message);
    this.name = "DeliveryFailedError";
  }
}

/**
 * The provider was contacted and acceptance was not disproven, or it returned
 * an id and the local sent-update failed. Callers must not send again.
 */
export class ProviderAcceptanceUnconfirmedError extends ChannelPlatformError {
  constructor(message: string) {
    super(message);
    this.name = "ProviderAcceptanceUnconfirmedError";
  }
}

/** Meta answered with an error code and no message id. That is a rejection, not a timeout. */
export function isConfirmedProviderRejection(error: unknown): boolean {
  if (error instanceof ValidationError && typeof error.metaErrorCode === "number") {
    return true;
  }
  // Duck-type across bundle copies of ValidationError (instanceof can fail when
  // channel-platform is duplicated in the api-server graph).
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; metaErrorCode?: unknown };
  return candidate.name === "ValidationError" && typeof candidate.metaErrorCode === "number";
}
