import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { LlmProviderError } from "@/services/llm/types";
import {
  generateRepositoryOnboarding,
  OnboardingGenerationError,
  OnboardingOutputError,
  parseOnboardingRequest,
  OnboardingRequestError,
} from "@/services/onboarding/onboarding-service";

export const runtime = "nodejs";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const repositoryId = id.trim();
  if (!UUID_PATTERN.test(repositoryId)) {
    return NextResponse.json({ error: "A valid repository ID is required" }, { status: 400 });
  }

  try {
    await parseOnboardingRequest(request);
  } catch (error) {
    if (error instanceof OnboardingRequestError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: "Request body must be valid JSON" }, { status: 400 });
  }

  try {
    const { data: repository, error: repositoryError } = await getSupabaseAdmin()
      .from("repositories").select("id").eq("id", repositoryId).maybeSingle();
    if (repositoryError) {
      console.error("Repository lookup failed for onboarding guide", {
        repositoryId,
        code: repositoryError.code,
      });
      return NextResponse.json({ error: "Unable to verify repository" }, { status: 500 });
    }
    if (!repository) return NextResponse.json({ error: "Repository not found" }, { status: 404 });

    const result = await generateRepositoryOnboarding(repositoryId);
    if (!result) {
      return NextResponse.json({ error: "Repository has no active indexed generation" }, { status: 409 });
    }
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof LlmProviderError) {
      const status = error.code === "configuration" ? 503 : error.code === "rate_limit" ? 429 : 502;
      return NextResponse.json({ error: error.message }, { status });
    }
    if (error instanceof OnboardingOutputError || error instanceof OnboardingGenerationError) {
      return NextResponse.json({ error: "Unable to generate a grounded onboarding guide" }, { status: 502 });
    }
    console.error("Repository onboarding generation failed", {
      repositoryId,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({ error: "Unable to generate repository onboarding guide" }, { status: 500 });
  }
}
