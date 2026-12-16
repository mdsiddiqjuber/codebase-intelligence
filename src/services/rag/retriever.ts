import { getActiveRepositoryGeneration } from "@/services/repository/active-generation";
import { searchLexicalCode } from "@/services/vector/lexical-search";
import { searchCodebase, type CodeSearchResult } from "@/services/vector/search";
import { searchSymbols } from "@/services/vector/symbol-search";
import { fuseHybridResults } from "./hybrid-ranker";
import type {
  RetrievalInput,
  RetrievalResult,
} from "./types";

const DEFAULT_TOP_K = 5;
const MAX_TOP_K = 50;

export interface RetrieverDeps {
  getActiveGeneration?: typeof getActiveRepositoryGeneration;
  vectorSearch?: typeof searchCodebase;
  lexicalSearch?: typeof searchLexicalCode;
  symbolSearch?: typeof searchSymbols;
}

export async function retrieveRelevantCode(
  {
    repositoryId,
    question,
    options,
  }: RetrievalInput,
  deps?: RetrieverDeps
): Promise<RetrievalResult> {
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

  const getActiveGeneration =
    deps?.getActiveGeneration ?? getActiveRepositoryGeneration;
  const vectorSearch = deps?.vectorSearch ?? searchCodebase;
  const lexicalSearch = deps?.lexicalSearch ?? searchLexicalCode;
  const symbolSearch = deps?.symbolSearch ?? searchSymbols;

  const generationId = await getActiveGeneration(normalizedRepositoryId);
  const candidateLimit = Math.min(Math.max(topK * 2, topK), MAX_TOP_K);

  // Search failures deliberately propagate to the caller.
  const [vectorResults, lexicalResults, symbolResults] = await Promise.all([
    vectorSearch({
      repositoryId: normalizedRepositoryId,
      query: normalizedQuestion,
      limit: candidateLimit,
      generationId,
    }),
    lexicalSearch({
      repositoryId: normalizedRepositoryId,
      query: normalizedQuestion,
      limit: candidateLimit,
      generationId,
    }),
    symbolSearch({
      repositoryId: normalizedRepositoryId,
      query: normalizedQuestion,
      limit: candidateLimit,
      generationId,
    }),
  ]);

  const filteredVectorResults: CodeSearchResult[] =
    minSimilarityScore === undefined
      ? vectorResults
      : vectorResults.filter((source) => source.score >= minSimilarityScore);

  const sources = fuseHybridResults(
    [filteredVectorResults, lexicalResults, symbolResults],
    {
      limit: topK,
      repositoryId: normalizedRepositoryId,
    }
  );

  return {
    query: normalizedQuestion,
    repositoryId: normalizedRepositoryId,
    sources,
  };
}
