import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  getFileGraphDetails,
  getRepositoryGraphOverview,
} from "@/services/graph/graph-queries";

export const runtime = "nodejs";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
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

  const { searchParams } = new URL(request.url);
  const rawFilePath = searchParams.get("filePath");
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

  if (rawFilePath !== null && rawFilePath.trim().length === 0) {
    return NextResponse.json(
      { error: "filePath must be non-empty when provided" },
      { status: 400 }
    );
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

    if (rawFilePath !== null) {
      const details = await getFileGraphDetails(
        repositoryId,
        rawFilePath.trim(),
        limit
      );
      return NextResponse.json(details);
    }

    const overview = await getRepositoryGraphOverview(repositoryId, limit);
    return NextResponse.json(overview);
  } catch (error) {
    console.error("Failed to query repository structural graph", {
      repositoryId,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Unable to query repository structural graph" },
      { status: 500 }
    );
  }
}
