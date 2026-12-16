import { GoogleGenAI, type GoogleGenAIOptions, type GoogleGenAIRequestOptions, type RetryConfig } from "@google/genai";
import { LlmProviderError, type LlmProviderErrorCode } from "../llm/types";
import type { PromptMessages } from "./prompt-builder";

const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

export const GEMINI_REQUEST_TIMEOUT_MS = 45_000;

export const GEMINI_RETRY_CONFIG: RetryConfig = {
  strategy: "attempt-count-backoff",
  maxRetries: 2,
  retryConnectionErrors: true,
  backoff: {
    initialInterval: 500,
    maxInterval: 4_000,
    exponent: 2,
    maxElapsedTime: 10_000,
  },
};

export const GEMINI_RETRY_CODES: string[] = ["408", "5XX"];

const FALLBACK_ELIGIBLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const FALLBACK_ELIGIBLE_ERROR_NAMES = new Set([
  "APIConnectionError",
  "APIConnectionTimeoutError",
  "ConnectionError",
  "RequestTimeoutError",
  "TimeoutError",
  "AbortError",
]);
const NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

export type GeminiProviderErrorCode = LlmProviderErrorCode;

export interface GeminiProviderErrorOptions {
  httpStatus?: number;
  fallbackEligible?: boolean;
}

export class GeminiProviderError extends LlmProviderError {
  constructor(
    code: GeminiProviderErrorCode,
    options?: GeminiProviderErrorOptions
  ) {
    const messages: Record<GeminiProviderErrorCode, string> = {
      configuration: "Gemini is not configured",
      rate_limit: "Gemini request limit reached",
      provider: "Gemini request failed",
      empty_response: "Gemini returned an empty response",
    };

    super(code, messages[code], {
      provider: "gemini",
      httpStatus: options?.httpStatus,
      fallbackEligible: options?.fallbackEligible ?? false,
    });
    this.name = "GeminiProviderError";
  }
}

export interface GeminiClientLike {
  interactions: {
    create(
      params: {
        model: string;
        system_instruction: string;
        input: string;
        store: false;
      },
      options?: GoogleGenAIRequestOptions
    ): Promise<{ output_text?: unknown }>;
  };
}

export interface GenerateAnswerDeps {
  createClient?: (options: GoogleGenAIOptions) => GeminiClientLike;
}

export function buildGeminiClientOptions(apiKey: string): GoogleGenAIOptions {
  return {
    apiKey,
    httpOptions: {
      timeout: GEMINI_REQUEST_TIMEOUT_MS,
    },
  };
}

export function buildGeminiRequestOptions(): GoogleGenAIRequestOptions {
  return {
    timeout_ms: GEMINI_REQUEST_TIMEOUT_MS,
    retries: GEMINI_RETRY_CONFIG,
    retry_codes: GEMINI_RETRY_CODES,
  };
}

export function isFallbackEligibleGeminiError(
  error: unknown,
  httpStatus = getHttpStatus(error)
): boolean {
  if (httpStatus !== undefined) {
    return FALLBACK_ELIGIBLE_HTTP_STATUSES.has(httpStatus);
  }

  if (!(error instanceof Error)) {
    return false;
  }

  if (FALLBACK_ELIGIBLE_ERROR_NAMES.has(error.name)) {
    return true;
  }

  if (error.name === "ContinuationInterruptedError" && "cause" in error) {
    const cause = (error as { cause?: unknown }).cause;
    if (cause !== undefined && cause !== error) {
      return isFallbackEligibleGeminiError(cause);
    }
  }

  if (error.name === "TypeError") {
    if (error.message === "fetch failed") {
      return true;
    }

    const cause = (error as { cause?: unknown }).cause;
    if (typeof cause === "object" && cause !== null) {
      const code = (cause as { code?: unknown }).code;
      if (typeof code === "string" && NETWORK_ERROR_CODES.has(code)) {
        return true;
      }
    }
  }

  return false;
}

export function classifyGeminiError(error: unknown): {
  category: GeminiProviderErrorCode;
  httpStatus?: number;
  fallbackEligible: boolean;
} {
  const httpStatus = getHttpStatus(error);
  const category: GeminiProviderErrorCode =
    httpStatus === 429 ? "rate_limit" : "provider";

  return {
    category,
    httpStatus,
    fallbackEligible: isFallbackEligibleGeminiError(error, httpStatus),
  };
}

export async function generateAnswer(
  messages: PromptMessages,
  deps?: GenerateAnswerDeps
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error("Gemini generation failed", {
      provider: "gemini",
      category: "configuration",
    });
    throw new GeminiProviderError("configuration");
  }

  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const [systemMessage, userMessage] = messages;
  const startedAt = Date.now();

  try {
    const createClient =
      deps?.createClient ?? ((options: GoogleGenAIOptions) => new GoogleGenAI(options));
    const client = createClient(buildGeminiClientOptions(apiKey));
    const response = await client.interactions.create(
      {
        model,
        system_instruction: systemMessage.content,
        input: userMessage.content,
        store: false,
      },
      buildGeminiRequestOptions()
    );

    if (typeof response.output_text !== "string" || response.output_text.trim().length === 0) {
      console.error("Gemini generation failed", {
        provider: "gemini",
        category: "empty_response",
        durationMs: Date.now() - startedAt,
      });
      throw new GeminiProviderError("empty_response");
    }

    return response.output_text;
  } catch (error) {
    if (error instanceof GeminiProviderError) {
      throw error;
    }

    const { category, httpStatus, fallbackEligible } = classifyGeminiError(error);
    console.error("Gemini generation failed", {
      provider: "gemini",
      category,
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      fallbackEligible,
      durationMs: Date.now() - startedAt,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });

    throw new GeminiProviderError(category, { httpStatus, fallbackEligible });
  }
}

export function getHttpStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  const candidate = error as {
    status?: unknown;
    statusCode?: unknown;
    cause?: unknown;
  };
  if (typeof candidate.status === "number") {
    return candidate.status;
  }

  if (typeof candidate.statusCode === "number") {
    return candidate.statusCode;
  }

  if (candidate.cause !== undefined && candidate.cause !== error) {
    return getHttpStatus(candidate.cause);
  }

  return undefined;
}
