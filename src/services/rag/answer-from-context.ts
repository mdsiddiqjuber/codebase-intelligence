import type { PromptMessages } from "./prompt-builder";
import type { CitationSource, ContextBuildResult, RepositoryAnswer } from "./types";

const INSUFFICIENT_EVIDENCE_ANSWER =
  "I couldn't find relevant repository evidence to answer this question.";
const CITATION_REFERENCE_PATTERN = /\[Source[^\]]*(?:\]|$)/gim;
const VALID_CITATION_PATTERN = /^\[Source[ \t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+([1-9]\d*)\]$/i;

/** Return null when any citation-like reference is malformed or unavailable. */
export function validateCitationReferences(
  answer: string,
  sources: readonly CitationSource[]
): string | null {
  const validIndexes = new Set(
    sources
      .map((source) => source.index)
      .filter((index) => Number.isInteger(index) && index > 0)
  );

  let hasInvalidReference = false;
  const validatedAnswer = answer.replace(CITATION_REFERENCE_PATTERN, (reference) => {
    const match = VALID_CITATION_PATTERN.exec(reference);
    if (!match) {
      hasInvalidReference = true;
      return reference;
    }

    const index = Number(match[1]);
    if (!validIndexes.has(index)) {
      hasInvalidReference = true;
      return reference;
    }
    return `[Source ${index}]`;
  });

  return hasInvalidReference ? null : validatedAnswer;
}

/** Turn built context into an answer without introducing provider-specific behavior. */
export async function answerFromContext(
  context: ContextBuildResult,
  buildMessages: () => PromptMessages,
  generate: (messages: PromptMessages) => Promise<string>
): Promise<RepositoryAnswer> {
  if (context.sources.length === 0) {
    return {
      answer: INSUFFICIENT_EVIDENCE_ANSWER,
      sources: [],
    };
  }

  const rawAnswer = await generate(buildMessages());
  const validatedAnswer = validateCitationReferences(rawAnswer, context.sources);
  return {
    answer: validatedAnswer ?? INSUFFICIENT_EVIDENCE_ANSWER,
    sources: context.sources,
  };
}
