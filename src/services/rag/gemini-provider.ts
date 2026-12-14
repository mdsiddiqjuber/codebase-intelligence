import { GoogleGenAI } from "@google/genai";
import type { PromptMessages } from "./prompt-builder";

const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

export type GeminiProviderErrorCode =
  | "configuration"
  | "rate_limit"
  | "provider"
  | "empty_response";

export class GeminiProviderError extends Error {
  constructor(readonly code: GeminiProviderErrorCode) {
    const messages: Record<GeminiProviderErrorCode, string> = {
      configuration: "Gemini is not configured",
      rate_limit: "Gemini request limit reached",
      provider: "Gemini request failed",
      empty_response: "Gemini returned an empty response",
    };

    super(messages[code]);
    this.name = "GeminiProviderError";
  }
}

export async function generateAnswer(messages: PromptMessages): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiProviderError("configuration");
  }

  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const [systemMessage, userMessage] = messages;

  try {
    const client = new GoogleGenAI({ apiKey });
    const response = await client.interactions.create({
      model,
      system_instruction: systemMessage.content,
      input: userMessage.content,
      store: false,
    });

    if (typeof response.output_text !== "string" || response.output_text.trim().length === 0) {
      throw new GeminiProviderError("empty_response");
    }

    return response.output_text;
  } catch (error) {
    if (error instanceof GeminiProviderError) {
      throw error;
    }

    if (getHttpStatus(error) === 429) {
      throw new GeminiProviderError("rate_limit");
    }

    throw new GeminiProviderError("provider");
  }
}

function getHttpStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  const candidate = error as { status?: unknown; statusCode?: unknown };
  if (typeof candidate.status === "number") {
    return candidate.status;
  }

  return typeof candidate.statusCode === "number"
    ? candidate.statusCode
    : undefined;
}
