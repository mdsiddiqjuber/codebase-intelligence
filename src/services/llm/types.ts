import type { PromptMessages } from "../rag/prompt-builder";

export type LlmProviderId = "gemini" | "groq";

export type LlmProviderErrorCode =
  | "configuration"
  | "rate_limit"
  | "provider"
  | "empty_response";

export interface LlmProviderErrorDetails {
  provider?: LlmProviderId;
  httpStatus?: number;
  fallbackEligible?: boolean;
}

export class LlmProviderError extends Error {
  readonly code: LlmProviderErrorCode;
  readonly provider?: LlmProviderId;
  readonly httpStatus?: number;
  readonly fallbackEligible: boolean;

  constructor(
    code: LlmProviderErrorCode,
    message?: string,
    details?: LlmProviderErrorDetails
  ) {
    const defaultMessages: Record<LlmProviderErrorCode, string> = {
      configuration: "LLM provider is not configured",
      rate_limit: "LLM request limit reached",
      provider: "LLM request failed",
      empty_response: "LLM returned an empty response",
    };

    super(message ?? defaultMessages[code]);
    this.name = "LlmProviderError";
    this.code = code;
    this.provider = details?.provider;
    this.httpStatus = details?.httpStatus;
    this.fallbackEligible = details?.fallbackEligible ?? false;
  }
}

export type LlmGenerateFn = (messages: PromptMessages) => Promise<string>;
