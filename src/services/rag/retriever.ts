import { searchCodebase } from "@/services/vector/search";
import type {
  RetrievalInput,
  RetrievalResult,
} from "./types";

const DEFAULT_TOP_K = 5;
const MAX_TOP_K = 50;

export async function retrieveRelevantCode({
  repositoryId,
  question,
  options,
}: RetrievalInput): Promise<RetrievalResult> {
  if (typeof repositoryId !== "string" || repositoryId.trim().length === 0) {
    throw new TypeError("repositoryId must be a non-empty string");
  }

  if (typeof question !== "string" || question.trim().length === 0) {
    throw new TypeError("question must be a non-empty string");
  }

  const normalizedRepositoryId = repositoryId.trim();
  const normalizedQuestion = question.trim();

  const topK = options?.topK ?? DEFAULT_TOP_K;
  if (!Number.isInteger(topK) || topK < 1 || topK > MAX_TOP_K) {
    throw new RangeError(`topK must be an integer between 1 and ${MAX_TOP_K}`);
  }

  const minSimilarityScore = options?.minSimilarityScore;
  if (
    minSimilarityScore !== undefined &&
    (typeof minSimilarityScore !== "number" ||
      !Number.isFinite(minSimilarityScore) ||
      minSimilarityScore < -1 ||
      minSimilarityScore > 1)
  ) {
    throw new RangeError("minSimilarityScore must be a finite number between -1 and 1");
  }

  // Search failures deliberately propagate to the caller.
  const searchResults = await searchCodebase({
    repositoryId: normalizedRepositoryId,
    query: normalizedQuestion,
    limit: topK,
  });

  const sources = minSimilarityScore === undefined
    ? searchResults
    : searchResults.filter((source) => source.score >= minSimilarityScore);

  return {
    query: normalizedQuestion,
    repositoryId: normalizedRepositoryId,
    sources,
  };
}
