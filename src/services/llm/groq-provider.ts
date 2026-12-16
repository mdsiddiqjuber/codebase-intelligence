import type { PromptMessages } from "../rag/prompt-builder";
import { LlmProviderError, type LlmProviderErrorCode } from "./types";

export const GROQ_CHAT_COMPLETIONS_ENDPOINT =
  "https://api.groq.com/openai/v1/chat/completions";
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";
export const GROQ_REQUEST_TIMEOUT_MS = 30_000;

export interface GroqProviderDeps {
  fetchFn?: typeof fetch;
}

export type GroqFailureType =
  | "configuration"
  | "http"
  | "timeout"
  | "connection"
  | "invalid_response"
  | "empty_response"
  | "unexpected";

const TIMEOUT_ERROR_NAMES = new Set(["TimeoutError", "AbortError"]);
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

function getErrorName(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    typeof (error as { name?: unknown }).name === "string"
  ) {
    return (error as { name: string }).name;
  }

  return "UnknownError";
}

function isTimeoutError(error: unknown): boolean {
  return TIMEOUT_ERROR_NAMES.has(getErrorName(error));
}

function isConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  if (error.name === "TypeError" && error.message === "fetch failed") {
    return true;
  }

  const cause = (error as { cause?: unknown }).cause;
  if (typeof cause === "object" && cause !== null) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === "string" && NETWORK_ERROR_CODES.has(code)) {
      return true;
    }
  }

  return error.name === "TypeError";
}

function extractMessageContent(payload: unknown): {
  validStructure: boolean;
  content?: string;
} {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return { validStructure: false };
  }

  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return { validStructure: false };
  }

  const firstChoice = choices[0];
  if (typeof firstChoice !== "object" || firstChoice === null) {
    return { validStructure: false };
  }

  const message = (firstChoice as { message?: unknown }).message;
  if (typeof message !== "object" || message === null) {
    return { validStructure: false };
  }

  const content = (message as { content?: unknown }).content;
  if (typeof content !== "string" || content.trim().length === 0) {
    return { validStructure: true };
  }

  return { validStructure: true, content };
}

export async function generateGroqAnswer(
  messages: PromptMessages,
  deps?: GroqProviderDeps
): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    console.error("Groq generation failed", {
      provider: "groq",
      category: "configuration",
      failureType: "configuration" satisfies GroqFailureType,
    });
    throw new LlmProviderError("configuration", "Groq is not configured", {
      provider: "groq",
      fallbackEligible: false,
    });
  }

  const model = process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL;
  const [systemMessage, userMessage] = messages;
  const fetchFn = deps?.fetchFn ?? fetch;
  const startedAt = Date.now();

  try {
    const response = await fetchFn(GROQ_CHAT_COMPLETIONS_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: systemMessage.role, content: systemMessage.content },
          { role: userMessage.role, content: userMessage.content },
        ],
      }),
      signal: AbortSignal.timeout(GROQ_REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      const category: LlmProviderErrorCode =
        response.status === 429 ? "rate_limit" : "provider";
      const message =
        category === "rate_limit"
          ? "Groq request limit reached"
          : "Groq request failed";

      console.error("Groq generation failed", {
        provider: "groq",
        category,
        failureType: "http" satisfies GroqFailureType,
        httpStatus: response.status,
        durationMs: Date.now() - startedAt,
      });

      throw new LlmProviderError(category, message, {
        provider: "groq",
        httpStatus: response.status,
        fallbackEligible: false,
      });
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (parseError) {
      console.error("Groq generation failed", {
        provider: "groq",
        category: "provider",
        failureType: "invalid_response" satisfies GroqFailureType,
        durationMs: Date.now() - startedAt,
        errorName: getErrorName(parseError),
      });
      throw new LlmProviderError(
        "provider",
        "Groq returned an invalid response",
        {
          provider: "groq",
          fallbackEligible: false,
        }
      );
    }

    const extracted = extractMessageContent(payload);
    if (!extracted.validStructure) {
      console.error("Groq generation failed", {
        provider: "groq",
        category: "provider",
        failureType: "invalid_response" satisfies GroqFailureType,
        durationMs: Date.now() - startedAt,
      });
      throw new LlmProviderError(
        "provider",
        "Groq returned an invalid response",
        {
          provider: "groq",
          fallbackEligible: false,
        }
      );
    }

    if (extracted.content === undefined) {
      console.error("Groq generation failed", {
        provider: "groq",
        category: "empty_response",
        failureType: "empty_response" satisfies GroqFailureType,
        durationMs: Date.now() - startedAt,
      });
      throw new LlmProviderError(
        "empty_response",
        "Groq returned an empty response",
        {
          provider: "groq",
          fallbackEligible: false,
        }
      );
    }

    return extracted.content;
  } catch (error) {
    if (error instanceof LlmProviderError) {
      throw error;
    }

    if (isTimeoutError(error)) {
      console.error("Groq generation failed", {
        provider: "groq",
        category: "provider",
        failureType: "timeout" satisfies GroqFailureType,
        durationMs: Date.now() - startedAt,
        errorName: getErrorName(error),
      });
      throw new LlmProviderError("provider", "Groq request timed out", {
        provider: "groq",
        fallbackEligible: false,
      });
    }

    const failureType: GroqFailureType = isConnectionError(error)
      ? "connection"
      : "unexpected";

    console.error("Groq generation failed", {
      provider: "groq",
      category: "provider",
      failureType,
      durationMs: Date.now() - startedAt,
      errorName: getErrorName(error),
    });

    throw new LlmProviderError("provider", "Groq request failed", {
      provider: "groq",
      fallbackEligible: false,
    });
  }
}
