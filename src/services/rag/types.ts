import type { CodeSearchResult } from "@/services/vector/search";

export interface RetrievalOptions {
  /** Maximum number of semantically ranked sources to request. */
  topK?: number;
  /** Minimum accepted cosine similarity score, inclusive. */
  minSimilarityScore?: number;
}

export interface RetrievalInput {
  repositoryId: string;
  question: string;
  options?: RetrievalOptions;
}

/** Search results already contain the complete source metadata needed for RAG. */
export type RetrievedSource = CodeSearchResult;

export interface RetrievalResult {
  query: string;
  repositoryId: string;
  sources: RetrievedSource[];
}
