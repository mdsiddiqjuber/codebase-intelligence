import { randomUUID } from "node:crypto";

export class RepositoryVectorWriteBlockedError extends Error {
  constructor() {
    super("Repository vector writes are blocked because deletion has started");
    this.name = "RepositoryVectorWriteBlockedError";
  }
}

export interface RepositoryVectorWriteDependencies {
  register: (repositoryId: string, writeId: string) => Promise<boolean>;
  settle: (repositoryId: string, writeId: string) => Promise<void>;
}

export async function withRegisteredRepositoryVectorWrite<T>(
  repositoryId: string,
  operation: () => Promise<T>,
  dependencies?: RepositoryVectorWriteDependencies
): Promise<T> {
  const deps = dependencies ?? await getDefaultDependencies();
  const writeId = randomUUID();
  if (!await deps.register(repositoryId, writeId)) {
    throw new RepositoryVectorWriteBlockedError();
  }

  // Keep the durable registration on any ambiguous failure. A transport error
  // does not prove that Qdrant stopped processing the request.
  const result = await operation();
  await deps.settle(repositoryId, writeId);
  return result;
}

async function getDefaultDependencies(): Promise<RepositoryVectorWriteDependencies> {
  const { getSupabaseAdmin } = await import("@/lib/supabase/admin");
  return {
    register: async (repositoryId, writeId) => {
      const { data, error } = await getSupabaseAdmin().rpc("register_repository_vector_write", {
        p_repository_id: repositoryId,
        p_write_id: writeId,
      } as never);
      if (error) throw error;
      return data === true;
    },
    settle: async (repositoryId, writeId) => {
      const { data, error } = await getSupabaseAdmin().rpc("settle_repository_vector_write", {
        p_repository_id: repositoryId,
        p_write_id: writeId,
      } as never);
      if (error) throw error;
      if (data !== true) throw new Error("Qdrant write registration could not be settled");
    },
  };
}
