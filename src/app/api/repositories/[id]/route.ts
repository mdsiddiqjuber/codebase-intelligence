import { NextResponse } from "next/server";
import {
  deleteRepositoryData,
  RepositoryDeletionFailure,
  RepositoryDeletionNotFoundError,
  RepositoryDeletionPendingError,
} from "@/services/repository/repository-deletion";
import { isRepositoryDeletionAuthorized } from "@/services/repository/repository-deletion-auth";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function DELETE(request: Request, { params }: RouteContext) {
  const { id } = await params;
  const deletionToken = process.env.REPOSITORY_DELETION_TOKEN;
  if (!deletionToken) {
    return NextResponse.json({ error: "Repository deletion is not configured" }, { status: 503 });
  }
  if (!isRepositoryDeletionAuthorized(request, deletionToken)) {
    return NextResponse.json({ error: "Repository deletion authorization required" }, { status: 401 });
  }
  try {
    await deleteRepositoryData(id);
    return NextResponse.json({ deleted: true, repositoryId: id });
  } catch (error) {
    if (error instanceof TypeError) {
      return NextResponse.json({ error: "Invalid repository ID" }, { status: 400 });
    }
    if (error instanceof RepositoryDeletionNotFoundError) {
      return NextResponse.json({ error: "Repository not found" }, { status: 404 });
    }
    if (error instanceof RepositoryDeletionPendingError) {
      const retryAfterSeconds = Math.max(1, Math.ceil((Date.parse(error.retryAt) - Date.now()) / 1000));
      return NextResponse.json({
        error: "Deletion is waiting for ingestion or vector-write work to settle. Retry after it stops; abandoned vector writes require the documented operator recovery procedure.",
        retryAfterSeconds,
      }, { status: 409 });
    }
    if (error instanceof RepositoryDeletionFailure) {
      console.error("Repository deletion cleanup failed", {
        repositoryId: id,
        stage: error.stage,
        errorName: error.cause instanceof Error ? error.cause.name : "UnknownError",
      });
      return NextResponse.json({
        error: error.stage === "vectors"
          ? "Repository vector cleanup failed. Retry deletion to continue cleanup."
          : "Repository deletion could not be finalized. Retry deletion to continue cleanup.",
      }, { status: error.stage === "vectors" ? 503 : 500 });
    }
    console.error("Repository deletion failed", {
      repositoryId: id,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({ error: "Repository deletion failed" }, { status: 500 });
  }
}
