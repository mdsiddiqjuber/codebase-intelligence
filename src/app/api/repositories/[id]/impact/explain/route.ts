import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { LlmProviderError } from "@/services/llm/types";
import { normalizeImpactAnalysisOptions } from "@/services/impact/impact-analyzer";
import {
  explainRepositoryImpact,
  ImpactExplainRequestError,
  ImpactExplanationOutputError,
  parseImpactExplainRequest,
} from "@/services/impact/impact-explanation-service";
import { ImpactPromptBudgetError } from "@/services/impact/impact-prompt-builder";

export const runtime = "nodejs";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const repositoryId = id.trim();
  if (!UUID_PATTERN.test(repositoryId)) {
    return NextResponse.json(
      { error: "A valid repository ID is required" },
      { status: 400 }
    );
  }

  let input: Awaited<ReturnType<typeof parseImpactExplainRequest>>;
  try {
    input = await parseImpactExplainRequest(request);
  } catch (error) {
    if (error instanceof ImpactExplainRequestError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: "Request body must be valid JSON" },
      { status: 400 }
    );
  }

  let options;
  try {
    options = normalizeImpactAnalysisOptions({
      maxDepth: input.maxDepth as number | undefined,
      limit: input.limit as number | undefined,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Invalid impact options" },
      { status: 400 }
    );
  }

  try {
    const { data: repository, error: repositoryError } = await getSupabaseAdmin()
      .from("repositories")
      .select("id")
      .eq("id", repositoryId)
      .maybeSingle();
    if (repositoryError) {
      console.error("Repository lookup failed for impact explanation", {
        repositoryId,
        code: repositoryError.code,
      });
      return NextResponse.json(
        { error: "Unable to verify repository" },
        { status: 500 }
      );
    }
    if (!repository) {
      return NextResponse.json({ error: "Repository not found" }, { status: 404 });
    }

    const result = await explainRepositoryImpact({
      repositoryId,
      symbolId: input.symbolId,
      ...options,
    });
    if (!result) {
      return NextResponse.json(
        { error: "Target symbol not found in active repository generation" },
        { status: 404 }
      );
    }
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof LlmProviderError) {
      const status = error.code === "configuration"
        ? 503
        : error.code === "rate_limit"
          ? 429
          : 502;
      return NextResponse.json({ error: error.message }, { status });
    }
    if (error instanceof ImpactExplanationOutputError) {
      return NextResponse.json(
        { error: "The explanation provider returned an invalid response" },
        { status: 502 }
      );
    }
    if (error instanceof ImpactPromptBudgetError) {
      return NextResponse.json(
        { error: "Unable to fit impact evidence within the configured explanation budget" },
        { status: 502 }
      );
    }
    console.error("Repository impact explanation failed", {
      repositoryId,
      symbolId: input.symbolId,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Unable to explain repository impact" },
      { status: 500 }
    );
  }
}
