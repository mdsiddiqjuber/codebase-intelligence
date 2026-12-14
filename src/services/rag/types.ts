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

export interface ContextBuilderOptions {
  maxContextChars?: number;
}

export interface ContextBuilderInput {
  retrieval: RetrievalResult;
  options?: ContextBuilderOptions;
}

export interface CitationSource {
  index: number;
  filePath: string;
  startLine: number;
  endLine: number;
  symbolName: string;
  symbolType: string;
  score: number;
}

export interface ContextBuildResult {
  query: string;
  repositoryId: string;
  context: string;
  sources: CitationSource[];
}

export interface RepositoryAnswer {
  answer: string;
  sources: CitationSource[];
}
