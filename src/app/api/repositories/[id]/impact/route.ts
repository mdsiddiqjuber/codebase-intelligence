import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  analyzeRepositoryImpact,
  normalizeImpactAnalysisOptions,
} from "@/services/impact/impact-analyzer";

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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON" },
      { status: 400 }
    );
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json(
      { error: "Request body must be a JSON object" },
      { status: 400 }
    );
  }

  const input = body as { symbolId?: unknown; maxDepth?: unknown; limit?: unknown };
  if (typeof input.symbolId !== "string" || !UUID_PATTERN.test(input.symbolId.trim())) {
    return NextResponse.json(
      { error: "A valid symbolId is required" },
      { status: 400 }
    );
  }
  if (input.maxDepth !== undefined && typeof input.maxDepth !== "number") {
    return NextResponse.json(
      { error: "maxDepth must be an integer between 1 and 5" },
      { status: 400 }
    );
  }
  if (input.limit !== undefined && typeof input.limit !== "number") {
    return NextResponse.json(
      { error: "limit must be an integer between 1 and 200" },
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
      console.error("Repository lookup failed for impact analysis", {
        repositoryId,
        code: repositoryError.code,
      });
      return NextResponse.json(
        { error: "Unable to verify repository" },
        { status: 500 }
      );
    }
    if (!repository) {
      return NextResponse.json(
        { error: "Repository not found" },
        { status: 404 }
      );
    }

    const result = await analyzeRepositoryImpact(
      repositoryId,
      input.symbolId.trim(),
      options
    );
    if (!result) {
      return NextResponse.json(
        { error: "Target symbol not found in active repository generation" },
        { status: 404 }
      );
    }
    return NextResponse.json(result);
  } catch (error) {
    console.error("Repository impact analysis failed", {
      repositoryId,
      symbolId: input.symbolId.trim(),
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Unable to analyze repository impact" },
      { status: 500 }
    );
  }
}
