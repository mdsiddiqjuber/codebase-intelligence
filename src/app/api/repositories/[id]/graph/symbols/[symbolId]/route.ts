import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getSymbolRelationships } from "@/services/graph/graph-queries";

export const runtime = "nodejs";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; symbolId: string }> }
) {
  const { id, symbolId: rawSymbolId } = await params;
  const repositoryId = id.trim();
  const symbolId = rawSymbolId.trim();

  if (!UUID_PATTERN.test(repositoryId)) {
    return NextResponse.json(
      { error: "A valid repository ID is required" },
      { status: 400 }
    );
  }

  if (!UUID_PATTERN.test(symbolId)) {
    return NextResponse.json(
      { error: "A valid symbol ID is required" },
      { status: 400 }
    );
  }

  const { searchParams } = new URL(request.url);
  const rawLimit = searchParams.get("limit");

  let limit: number | undefined;
  if (rawLimit !== null) {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      return NextResponse.json(
        { error: "limit must be an integer between 1 and 200" },
        { status: 400 }
      );
    }
    limit = parsed;
  }

  try {
    const { data: repository, error: repoError } = await getSupabaseAdmin()
      .from("repositories")
      .select("id")
      .eq("id", repositoryId)
      .maybeSingle();

    if (repoError) {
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

    const relationships = await getSymbolRelationships(
      repositoryId,
      symbolId,
      limit
    );

    if (!relationships) {
      return NextResponse.json(
        { error: "Symbol not found in active repository generation" },
        { status: 404 }
      );
    }

    return NextResponse.json(relationships);
  } catch (error) {
    console.error("Failed to query symbol structural relationships", {
      repositoryId,
      symbolId,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Unable to query symbol structural relationships" },
      { status: 500 }
    );
  }
}
