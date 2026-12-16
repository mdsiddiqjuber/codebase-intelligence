import { getBlob } from "./github";
import { GitHubRateLimitError } from "./github";

export class SourceFetchError extends Error {
  constructor(filePath: string, cause: unknown) {
    super(`Failed to fetch source file ${filePath}.`, { cause });
    this.name = "SourceFetchError";
  }
}

export async function fetchSourceFile(
  owner: string,
  repo: string,
  sha: string,
  filePath = sha
) {
  let blob: Awaited<ReturnType<typeof getBlob>>;
  try {
    blob = await getBlob(owner, repo, sha);
  } catch (error) {
    if (error instanceof GitHubRateLimitError) {
      throw error;
    }
    throw new SourceFetchError(filePath, error);
  }

  if (blob.encoding !== "base64") {
    throw new SourceFetchError(
      filePath,
      new Error(`Unexpected GitHub blob encoding: ${blob.encoding}`)
    );
  }

  return Buffer.from(blob.content, "base64").toString("utf-8");
}
