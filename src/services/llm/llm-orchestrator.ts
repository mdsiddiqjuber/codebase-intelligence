import { generateAnswer as generateGeminiAnswer } from "../rag/gemini-provider";
import type { PromptMessages } from "../rag/prompt-builder";
import { generateGroqAnswer } from "./groq-provider";
import { LlmProviderError, type LlmGenerateFn } from "./types";

export interface LlmOrchestratorDeps {
  generatePrimary?: LlmGenerateFn;
  generateFallback?: LlmGenerateFn;
}

export async function generateWithFallback(
  messages: PromptMessages,
  deps?: LlmOrchestratorDeps
): Promise<string> {
  const generatePrimary = deps?.generatePrimary ?? generateGeminiAnswer;
  const generateFallback = deps?.generateFallback ?? generateGroqAnswer;
  const startedAt = Date.now();

  try {
    const answer = await generatePrimary(messages);
    console.info("LLM generation completed", {
      providerAttempted: "gemini",
      providerUsed: "gemini",
      fallbackUsed: false,
      durationMs: Date.now() - startedAt,
    });
    return answer;
  } catch (primaryError) {
    const primaryIsProviderError = primaryError instanceof LlmProviderError;
    const fallbackEligible =
      primaryIsProviderError && primaryError.fallbackEligible;

    if (!fallbackEligible) {
      console.error("LLM generation failed without fallback", {
        providerAttempted: "gemini",
        fallbackAttempted: false,
        category: primaryIsProviderError ? primaryError.code : "unexpected",
        ...(primaryIsProviderError && primaryError.httpStatus !== undefined
          ? { httpStatus: primaryError.httpStatus }
          : {}),
        durationMs: Date.now() - startedAt,
      });
      throw primaryError;
    }

    try {
      const fallbackAnswer = await generateFallback(messages);
      console.warn("LLM generation completed via fallback", {
        providerAttempted: "gemini",
        fallbackProvider: "groq",
        providerUsed: "groq",
        fallbackUsed: true,
        primaryFailureCategory: primaryError.code,
        ...(primaryError.httpStatus !== undefined
          ? { primaryHttpStatus: primaryError.httpStatus }
          : {}),
        durationMs: Date.now() - startedAt,
      });
      return fallbackAnswer;
    } catch (fallbackError) {
      const fallbackIsProviderError = fallbackError instanceof LlmProviderError;
      console.error("LLM generation failed across all providers", {
        providerAttempted: "gemini",
        fallbackProvider: "groq",
        fallbackAttempted: true,
        primaryFailureCategory: primaryError.code,
        ...(primaryError.httpStatus !== undefined
          ? { primaryHttpStatus: primaryError.httpStatus }
          : {}),
        fallbackFailureCategory: fallbackIsProviderError
          ? fallbackError.code
          : "provider",
        ...(fallbackIsProviderError && fallbackError.httpStatus !== undefined
          ? { fallbackHttpStatus: fallbackError.httpStatus }
          : {}),
        durationMs: Date.now() - startedAt,
      });

      if (fallbackIsProviderError) {
        throw fallbackError;
      }

      throw new LlmProviderError("provider", "LLM request failed", {
        provider: "groq",
        fallbackEligible: false,
      });
    }
  }
}
