/** Normalized provider error codes. Every adapter maps its failures to one of these. */
export type ProviderErrorCode =
  | "provider_unavailable"
  | "model_not_found"
  | "invalid_request"
  | "rate_limited"
  | "unauthorized"
  | "quota_exceeded"
  | "timeout"
  | "cancelled"
  | "bad_response"
  | "unknown";

export interface ProviderErrorInit {
  code: ProviderErrorCode;
  message: string;
  /** Technical detail for logs. Never shown to the user as the main message. */
  detail?: string;
  /** True when the same request may succeed after a short wait. */
  retryable?: boolean;
  /** Recovery hint that replaces the default hint for this error code. */
  recovery?: string;
  cause?: unknown;
}

/**
 * A provider failure with a stable code, a message fit for the user, and a
 * recovery hint. Adapters must not leak raw HTTP or JSON into `message`.
 */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly detail: string | undefined;
  readonly retryable: boolean;
  readonly recovery: string;

  constructor(init: ProviderErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "ProviderError";
    this.code = init.code;
    this.detail = init.detail;
    this.retryable =
      init.retryable ??
      (init.code === "provider_unavailable" ||
        init.code === "rate_limited" ||
        init.code === "timeout");
    this.recovery = init.recovery ?? RECOVERY[init.code];
  }
}

const RECOVERY: Record<ProviderErrorCode, string> = {
  provider_unavailable:
    "Check the connection to the model service (run `kia doctor`) and try again.",
  model_not_found: "Select a model from the available model list.",
  invalid_request: "Check the request settings: model name, context length, and message roles.",
  rate_limited: "Wait a moment and try again.",
  unauthorized: "Check the API key or sign in again.",
  quota_exceeded: "Wait for the quota to reset or raise the limit in your account settings.",
  timeout: "Try again, use a smaller model, or increase the request timeout.",
  cancelled: "The request was stopped. Send it again when you are ready.",
  bad_response: "The server sent an unexpected answer. Check the server version.",
  unknown: "Check the provider logs for details.",
};

/** Normalize an unknown thrown value into a ProviderError. */
export function toProviderError(value: unknown): ProviderError {
  if (value instanceof ProviderError) return value;
  if (value instanceof Error && value.name === "AbortError") {
    return new ProviderError({
      code: "cancelled",
      message: "The request was cancelled.",
      cause: value,
    });
  }
  const message = value instanceof Error ? value.message : String(value);
  return new ProviderError({
    code: "unknown",
    message: "The model provider failed.",
    detail: message,
    cause: value,
  });
}
