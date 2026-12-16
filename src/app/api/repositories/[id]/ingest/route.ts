import { NextResponse } from "next/server";

import { supabase } from "@/lib/supabase/client";
import {
  ActiveIngestionJobError,
  getRepositoryIngestionStatus,
  resumeRepositoryIngestion,
  startRepositoryIngestion,
} from "@/services/ingestion/repository-ingestion";
import { IngestionJobNotFoundError } from "@/services/ingestion/checkpoint-store";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function getRepository(repositoryId: string) {
  const { data, error } = await supabase
    .from("repositories")
    .select("id,name,owner,default_branch")
    .eq("id", repositoryId)
    .single();
  if (error || !data) return null;
  return data;
}

export async function GET(request: Request, { params }: RouteContext) {
  try {
    const { id } = await params;
    const repository = await getRepository(id);
    if (!repository) {
      return NextResponse.json({ error: "Repository not found" }, { status: 404 });
    }

    const jobId = new URL(request.url).searchParams.get("jobId") ?? undefined;
    const status = await getRepositoryIngestionStatus(id, jobId);
    if (!status.job) {
      return NextResponse.json({ error: "No ingestion job found" }, { status: 404 });
    }

    return NextResponse.json({
      jobId: status.job.id,
      status: status.job.status,
      commitSha: status.job.commit_sha,
      generationId: status.job.generation_id,
      discoveredFiles: status.job.discovered_files,
      eligibleFiles: status.job.total_files,
      attemptedFiles: status.attemptedFiles,
      completedFiles: status.job.completed_files,
      failedFiles: status.job.failed_files,
      extractedChunks: status.job.extracted_chunks,
      indexedChunks: status.job.indexed_chunks,
      lastError: status.job.last_error,
      updatedAt: status.job.updated_at,
      completedAt: status.job.completed_at,
      failures: status.failures,
    });
  } catch (error) {
    if (error instanceof IngestionJobNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    console.error("Failed to read repository ingestion status", error);
    return NextResponse.json({ error: "Failed to read ingestion status" }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { id } = await params;
    const repository = await getRepository(id);
    if (!repository) {
      return NextResponse.json({ error: "Repository not found" }, { status: 404 });
    }

    let body: { action?: unknown; jobId?: unknown } = {};
    const rawBody = await request.text();
    if (rawBody.trim()) {
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
        }
        body = parsed as { action?: unknown; jobId?: unknown };
      } catch {
        return NextResponse.json({ error: "Request body must be valid JSON" }, { status: 400 });
      }
    }

    const action = body.action ?? "start";
    if (action === "resume") {
      if (typeof body.jobId !== "string" || body.jobId.trim() === "") {
        return NextResponse.json(
          { error: "jobId is required when action is resume" },
          { status: 400 }
        );
      }

      const result = await resumeRepositoryIngestion(repository, body.jobId.trim());
      return NextResponse.json(result, {
        status: result.status === "completed" ? 200 : 500,
      });
    }

    if (action !== "start") {
      return NextResponse.json(
        { error: "action must be start or resume" },
        { status: 400 }
      );
    }

    const result = await startRepositoryIngestion(repository);
    return NextResponse.json(result, {
      status: result.status === "completed" ? 200 : 500,
    });
  } catch (error) {
    if (error instanceof ActiveIngestionJobError) {
      return NextResponse.json(
        { error: error.message, jobId: error.activeJobId },
        { status: 409 }
      );
    }
    if (error instanceof IngestionJobNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }

    console.error("Repository ingestion request failed", error);
    return NextResponse.json(
      { error: "Repository ingestion failed" },
      { status: 500 }
    );
  }
}
