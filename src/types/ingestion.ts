export type IngestionJobStatus =
  | "pending"
  | "processing"
  | "paused"
  | "failed"
  | "completed";

export type IngestionFailureStage =
  | "fetch"
  | "parser"
  | "processing"
  | "embedding"
  | "indexing";

export interface IngestionResult {
  jobId: string;
  repositoryId: string;
  commitSha: string;
  generationId: string;
  status: IngestionJobStatus;
  lastError: string | null;
  discoveredFiles: number;
  eligibleFiles: number;
  totalFiles: number;
  processableFiles: number;
  attemptedFiles: number;
  processedFiles: number;
  failedFiles: number;
  extractedChunks: number;
  indexedChunks: number;
  totalChunks: number;
  fetchFailures: number;
  parserFailures: number;
  processingFailures: number;

  failures: {
    filePath: string;
    error: string;
    stage: IngestionFailureStage;
  }[];
}
