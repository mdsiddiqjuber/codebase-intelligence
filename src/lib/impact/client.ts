import type { ImpactAnalysisResult } from "@/services/impact/impact-analyzer";
import type { ImpactExplanationResult } from "@/services/impact/impact-explanation-service";

async function postImpactRequest<T>(
  url: string,
  symbolId: string,
  signal: AbortSignal
): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbolId }),
    signal,
  });
  const payload = await response.json().catch(() => null) as
    | (T & { error?: never })
    | { error?: string }
    | null;

  if (!response.ok) {
    const message = payload && "error" in payload && typeof payload.error === "string"
      ? payload.error
      : `Request failed with status ${response.status}`;
    throw new Error(message);
  }
  if (!payload) throw new Error("The impact API returned an empty response.");
  return payload as T;
}

export function analyzeSymbolImpact(
  repositoryId: string,
  symbolId: string,
  signal: AbortSignal
): Promise<ImpactAnalysisResult> {
  return postImpactRequest(
    `/api/repositories/${repositoryId}/impact`,
    symbolId,
    signal
  );
}

export function explainSymbolImpact(
  repositoryId: string,
  symbolId: string,
  signal: AbortSignal
): Promise<ImpactExplanationResult> {
  return postImpactRequest(
    `/api/repositories/${repositoryId}/impact/explain`,
    symbolId,
    signal
  );
}
