import { buildContext } from "./context-builder";
import { generateWithFallback } from "../llm/llm-orchestrator";
import { answerFromContext } from "./answer-from-context";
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
    | "LLM generation" = "retrieval";

  try {
    const retrieval = await retrieveRelevantCode({ repositoryId, question });

    stage = "context building";
    const context = buildContext({ retrieval });

    return await answerFromContext(context, () => {
      stage = "prompt building";
      return buildPromptMessages(context);
    }, (messages) => {
      stage = "LLM generation";
      return generateWithFallback(messages);
    });
  } catch (error) {
    console.error("Repository question answering failed", {
      stage,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });

    throw error;
  }
}
