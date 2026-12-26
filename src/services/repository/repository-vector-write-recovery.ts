const REPOSITORY_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface RepositoryVectorWriteRecoveryConfirmation {
  workersStopped: boolean;
  qdrantRequestsDrained: boolean;
}

export class RepositoryVectorWriteRecoveryRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepositoryVectorWriteRecoveryRejectedError";
  }
}

export class RepositoryVectorWriteRecoveryFailure extends Error {
  readonly stage: "database" | "vectors" | "verification";

  constructor(stage: "database" | "vectors" | "verification", cause: unknown) {
    super(`Repository vector-write recovery ${stage} step failed`, { cause });
    this.name = "RepositoryVectorWriteRecoveryFailure";
    this.stage = stage;
  }
}

export interface RepositoryVectorWriteRecoveryDependencies {
  assertQuiescent: (repositoryId: string) => Promise<void>;
  deleteVectors: (repositoryId: string) => Promise<void>;
  hasVectors: (repositoryId: string) => Promise<boolean>;
  clearRegistrations: (repositoryId: string) => Promise<void>;
}

export async function recoverStrandedRepositoryVectorWrites(
  repositoryId: string,
  confirmation: RepositoryVectorWriteRecoveryConfirmation,
  dependencies?: Partial<RepositoryVectorWriteRecoveryDependencies>
): Promise<void> {
  if (typeof repositoryId !== "string" || !REPOSITORY_ID_PATTERN.test(repositoryId)) {
    throw new TypeError("Invalid repository ID");
  }
  if (confirmation?.workersStopped !== true || confirmation?.qdrantRequestsDrained !== true) {
    throw new RepositoryVectorWriteRecoveryRejectedError(
      "Recovery requires explicit confirmation that workers stopped and Qdrant requests drained"
    );
  }

  const deps = { ...defaultDependencies(), ...dependencies };
  try {
    await deps.assertQuiescent(repositoryId);
  } catch (error) {
    if (error instanceof RepositoryVectorWriteRecoveryRejectedError) throw error;
    throw new RepositoryVectorWriteRecoveryFailure("database", error);
  }

  try {
    await deps.deleteVectors(repositoryId);
  } catch (error) {
    throw new RepositoryVectorWriteRecoveryFailure("vectors", error);
  }

  let vectorsRemain: boolean;
  try {
    vectorsRemain = await deps.hasVectors(repositoryId);
  } catch (error) {
    throw new RepositoryVectorWriteRecoveryFailure("verification", error);
  }
  if (vectorsRemain) {
    throw new RepositoryVectorWriteRecoveryFailure("verification", new Error("Repository points remain after cleanup"));
  }

  try {
    await deps.clearRegistrations(repositoryId);
  } catch (error) {
    if (error instanceof RepositoryVectorWriteRecoveryRejectedError) throw error;
    throw new RepositoryVectorWriteRecoveryFailure("database", error);
  }
}

function defaultDependencies(): RepositoryVectorWriteRecoveryDependencies {
  return {
    assertQuiescent: async (repositoryId) => {
      const { getSupabaseAdmin } = await import("../../lib/supabase/admin");
      const { data, error } = await getSupabaseAdmin().rpc("assert_repository_vector_write_recovery", {
        p_repository_id: repositoryId,
        p_confirm_workers_stopped: true,
        p_confirm_qdrant_requests_drained: true,
      } as never);
      if (error?.code === "P0002") throw new RepositoryVectorWriteRecoveryRejectedError("Repository or deletion marker was not found");
      if (error?.code === "55000" || error?.code === "42501") {
        throw new RepositoryVectorWriteRecoveryRejectedError("Database safety checks refused vector-write recovery");
      }
      if (error) throw error;
      if (data !== true) throw new RepositoryVectorWriteRecoveryRejectedError("Database safety checks refused vector-write recovery");
    },
    deleteVectors: async (repositoryId) => {
      const { deleteAllRepositoryCodeChunks } = await import("../vector/batch-indexer");
      await deleteAllRepositoryCodeChunks(repositoryId, "strong");
    },
    hasVectors: async (repositoryId) => {
      const { repositoryHasCodeChunks } = await import("../vector/batch-indexer");
      return repositoryHasCodeChunks(repositoryId);
    },
    clearRegistrations: async (repositoryId) => {
      const { getSupabaseAdmin } = await import("../../lib/supabase/admin");
      const { data, error } = await getSupabaseAdmin().rpc("recover_repository_vector_writes", {
        p_repository_id: repositoryId,
        p_confirm_workers_stopped: true,
        p_confirm_qdrant_requests_drained: true,
      } as never);
      if (error?.code === "P0002") throw new RepositoryVectorWriteRecoveryRejectedError("Repository or deletion marker was not found");
      if (error?.code === "55000" || error?.code === "42501") {
        throw new RepositoryVectorWriteRecoveryRejectedError("Database safety checks refused vector-write recovery");
      }
      if (error) throw error;
      if (typeof data !== "number" && typeof data !== "string") {
        throw new Error("Recovery RPC returned an unexpected result");
      }
    },
  };
}
