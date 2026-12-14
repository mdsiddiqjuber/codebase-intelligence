import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase/client";
import { answerRepositoryQuestion } from "@/services/rag/answer-service";
import { GeminiProviderError } from "@/services/rag/gemini-provider";

export const runtime = "nodejs";

const MAX_QUESTION_LENGTH = 2_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

  const question = (body as { question?: unknown }).question;
  if (typeof question !== "string" || question.trim().length === 0) {
    return NextResponse.json(
      { error: "A non-empty question is required" },
      { status: 400 }
    );
  }

  const normalizedQuestion = question.trim();
  if (normalizedQuestion.length > MAX_QUESTION_LENGTH) {
    return NextResponse.json(
      { error: `Question must be at most ${MAX_QUESTION_LENGTH} characters` },
      { status: 400 }
    );
  }

  try {
    const { data: repository, error: repositoryError } = await supabase
      .from("repositories")
      .select("id")
      .eq("id", repositoryId)
      .maybeSingle();

    if (repositoryError) {
      console.error("Repository lookup failed for ask request", {
        code: repositoryError.code,
        message: repositoryError.message,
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

    const result = await answerRepositoryQuestion(repositoryId, normalizedQuestion);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof GeminiProviderError) {
      const status = error.code === "configuration"
        ? 503
        : error.code === "rate_limit"
          ? 429
          : 502;

      return NextResponse.json(
        { error: error.message },
        { status }
      );
    }

    console.error("Repository question answering failed");
    return NextResponse.json(
      { error: "Unable to answer question for this repository" },
      { status: 500 }
    );
  }
}
