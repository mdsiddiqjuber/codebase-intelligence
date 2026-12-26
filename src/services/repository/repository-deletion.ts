const REPOSITORY_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class RepositoryDeletionNotFoundError extends Error {
  constructor() {
    super("Repository not found");
    this.name = "RepositoryDeletionNotFoundError";
  }
}

export class RepositoryDeletionPendingError extends Error {
  readonly retryAt: string;

  constructor(retryAt: string) {
    super("Repository deletion is waiting for active ingestion work to stop");
    this.name = "RepositoryDeletionPendingError";
    this.retryAt = retryAt;
  }
}

export class RepositoryDeletionFailure extends Error {
  readonly stage: "vectors" | "database";

  constructor(stage: "vectors" | "database", cause: unknown) {
    super(`Repository deletion ${stage} cleanup failed`, { cause });
    this.name = "RepositoryDeletionFailure";
    this.stage = stage;
  }
}

export interface RepositoryDeletionDependencies {
  begin: (repositoryId: string) => Promise<string>;
  deleteVectors: (repositoryId: string) => Promise<void>;
  finalize: (repositoryId: string) => Promise<boolean>;
  now?: () => number;
}

export async function deleteRepositoryData(
  repositoryId: string,
  dependencies?: Partial<RepositoryDeletionDependencies>
): Promise<void> {
  if (typeof repositoryId !== "string" || !REPOSITORY_ID_PATTERN.test(repositoryId)) {
    throw new TypeError("Invalid repository ID");
  }
  const deps = { ...defaultDependencies(), ...dependencies };

  let retryAt: string;
  try {
    retryAt = await deps.begin(repositoryId);
  } catch (error) {
    if (error instanceof RepositoryDeletionNotFoundError) throw error;
    throw new RepositoryDeletionFailure("database", error);
  }
  const retryAtMs = Date.parse(retryAt);
  if (!Number.isFinite(retryAtMs)) {
    throw new RepositoryDeletionFailure("database", new Error("Invalid deletion drain time"));
  }
  if (retryAtMs > (deps.now ?? Date.now)()) {
    throw new RepositoryDeletionPendingError(retryAt);
  }

  try {
    await deps.deleteVectors(repositoryId);
  } catch (error) {
    throw new RepositoryDeletionFailure("vectors", error);
  }

  let finalized: boolean;
  try {
    // The RPC treats a concurrently completed deletion as success and returns
    // false only when the durable drain conditions are not yet satisfied.
    finalized = await deps.finalize(repositoryId);
  } catch (error) {
    if (error instanceof RepositoryDeletionNotFoundError) return;
    throw new RepositoryDeletionFailure("database", error);
  }
  if (!finalized) throw new RepositoryDeletionPendingError(retryAt);
}

function defaultDependencies(): RepositoryDeletionDependencies {
  return {
    begin: async (repositoryId) => {
      const { getSupabaseAdmin } = await import("../../lib/supabase/admin");
      const { data, error } = await getSupabaseAdmin().rpc("begin_repository_deletion", {
        p_repository_id: repositoryId,
      } as never);
      if (error?.code === "P0002") throw new RepositoryDeletionNotFoundError();
      if (error) throw error;
      return data as string;
    },
    deleteVectors: async (repositoryId) => {
      const { deleteAllRepositoryCodeChunks } = await import("../vector/batch-indexer");
      await deleteAllRepositoryCodeChunks(repositoryId, "strong");
    },
    finalize: async (repositoryId) => {
      const { getSupabaseAdmin } = await import("../../lib/supabase/admin");
      const { data, error } = await getSupabaseAdmin().rpc("finalize_repository_deletion", {
        p_repository_id: repositoryId,
      } as never);
      if (error?.code === "P0002") throw new RepositoryDeletionNotFoundError();
      if (error) throw error;
      return data === true;
    },
  };
}
