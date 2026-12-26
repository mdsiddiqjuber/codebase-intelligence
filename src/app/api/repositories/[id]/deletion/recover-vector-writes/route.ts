import { NextResponse } from "next/server";
import { isRepositoryDeletionAuthorized } from "@/services/repository/repository-deletion-auth";
import {
  recoverStrandedRepositoryVectorWrites,
  RepositoryVectorWriteRecoveryFailure,
  RepositoryVectorWriteRecoveryRejectedError,
} from "@/services/repository/repository-vector-write-recovery";

export const runtime = "nodejs";
const RECOVERY_ENABLED_FOR_INITIAL_RELEASE: boolean = false;

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, { params }: RouteContext) {
  if (RECOVERY_ENABLED_FOR_INITIAL_RELEASE !== true) {
    return NextResponse.json({ error: "Repository vector-write recovery is unavailable" }, { status: 404 });
  }
  const { id } = await params;
  const deletionToken = process.env.REPOSITORY_DELETION_TOKEN;
  if (!deletionToken) {
    return NextResponse.json({ error: "Repository deletion is not configured" }, { status: 503 });
  }
  if (!isRepositoryDeletionAuthorized(request, deletionToken)) {
    return NextResponse.json({ error: "Repository deletion authorization required" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid recovery confirmation" }, { status: 400 });
  }
  const record = body as Record<string, unknown>;
  if (
    Object.keys(record).length !== 2
    || record.confirmWorkersStopped !== true
    || record.confirmQdrantRequestsDrained !== true
  ) {
    return NextResponse.json({
      error: "Confirm that all workers are stopped and all potentially active Qdrant write requests have drained",
    }, { status: 400 });
  }

  try {
    await recoverStrandedRepositoryVectorWrites(id, {
      workersStopped: true,
      qdrantRequestsDrained: true,
    });
    return NextResponse.json({ recovered: true, repositoryId: id });
  } catch (error) {
    if (error instanceof TypeError) {
      return NextResponse.json({ error: "Invalid repository ID" }, { status: 400 });
    }
    if (error instanceof RepositoryVectorWriteRecoveryRejectedError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof RepositoryVectorWriteRecoveryFailure) {
      console.error("Repository vector-write recovery failed", {
        repositoryId: id,
        stage: error.stage,
        errorName: error.cause instanceof Error ? error.cause.name : "UnknownError",
      });
      return NextResponse.json({
        error: error.stage === "vectors"
          ? "Repository vector cleanup failed. Registrations were retained."
          : error.stage === "verification"
            ? "Repository vector cleanup could not be verified. Registrations were retained."
            : "Recovery could not be finalized. Registrations were retained.",
      }, { status: error.stage === "database" ? 409 : 503 });
    }
    console.error("Repository vector-write recovery failed", {
      repositoryId: id,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({ error: "Repository vector-write recovery failed" }, { status: 500 });
  }
}
