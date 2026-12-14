import { buildContext } from "./context-builder";
import { generateAnswer } from "./gemini-provider";
import { buildPromptMessages } from "./prompt-builder";
import { retrieveRelevantCode } from "./retriever";
import type { RepositoryAnswer } from "./types";

export async function answerRepositoryQuestion(
  repositoryId: string,
  question: string
): Promise<RepositoryAnswer> {
  let stage:
    | "retrieval"
    | "context building"
    | "prompt building"
    | "Gemini generation" = "retrieval";

  try {
    const retrieval = await retrieveRelevantCode({ repositoryId, question });

    stage = "context building";
    const context = buildContext({ retrieval });

    stage = "prompt building";
    const messages = buildPromptMessages(context);

    stage = "Gemini generation";
    const answer = await generateAnswer(messages);

    return {
      answer,
      sources: context.sources,
    };
  } catch (error) {
    const diagnostic = error instanceof Error
      ? {
          name: error.name,
          message: error.message,
          stack: error.stack,
        }
      : {
          name: typeof error,
          message: String(error),
          stack: undefined,
        };

    console.error("Repository question answering failed", {
      stage,
      ...diagnostic,
    });

    throw error;
  }
}
