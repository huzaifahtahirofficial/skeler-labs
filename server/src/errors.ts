export class StoreError extends Error {
  code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.code = code;
    this.name = "StoreError";
  }
}

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "HttpError";
  }
}

export function isStoreError(err: unknown, code: string): boolean {
  return err instanceof StoreError && err.code === code;
}

export function pgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as Record<string, unknown>;
  if (typeof e.code === "string") return e.code;
  if (e.cause && typeof e.cause === "object") {
    const cause = e.cause as Record<string, unknown>;
    if (typeof cause.code === "string") return cause.code;
  }
  return undefined;
}

export const E = {
  notFound: "not_found",
  alreadySolved: "already_solved",
  slugTaken: "slug_taken",
  flagRequired: "flag_required",
  flagsRequired: "flags_required",
  flagsMissing: "flags_missing",
  userFlagFirst: "user_flag_first",
  invalidStage: "invalid_stage",
  invalidTrack: "invalid_track",
  domainTaken: "domain_taken",
  applicationHandled: "application_handled",
  sessionNotRunning: "session_not_running",
  emailTaken: "email_taken",
  handleTaken: "handle_taken",
  accountSuspended: "account_suspended",
  avatarSlugTaken: "avatar_slug_taken",
  discountInvalid: "discount_invalid",
  discountExists: "discount_exists",
  verificationInvalid: "verification_invalid",
  sessionAlreadyActive: "session_already_active",
  onboardingEdge: "onboarding_edge",
  phoneTaken: "phone_taken",
  otpInvalid: "otp_invalid",
  resetInvalid: "reset_invalid",
  invalidCollectionLab: "invalid_collection_lab",
  unknownRank: "unknown_rank",
  upgradePending: "upgrade_pending",
  voucherInvalid: "voucher_invalid",
  alreadyReviewed: "already_reviewed",
} as const;
