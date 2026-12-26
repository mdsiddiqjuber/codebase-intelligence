import { NextRequest, NextResponse } from "next/server";
import { supabase } from "@/lib/supabase/client";
import { parseGitHubRepositoryUrl } from "@/lib/repositories/github-url";
import {
  getGitHubRepositoryMetadata,
  GitHubApiError,
  GitHubNetworkError,
  GitHubRateLimitError,
  type GitHubRepositoryMetadata,
  GitHubResponseError,
} from "@/services/repository/github";

export async function POST(request: NextRequest) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Request body must be valid JSON" }, { status: 400 });
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }
    const githubUrl = (body as { githubUrl?: unknown }).githubUrl;

    if (typeof githubUrl !== "string" || !githubUrl.trim()) {
      return NextResponse.json(
        { error: "GitHub URL is required" },
        { status: 400 }
      );
    }

    const coordinates = parseGitHubRepositoryUrl(githubUrl);
    if (!coordinates) {
      return NextResponse.json(
        { error: "Please provide a valid GitHub repository URL" },
        { status: 400 }
      );
    }

    let githubData: GitHubRepositoryMetadata;
    try {
      githubData = await getGitHubRepositoryMetadata(
        coordinates.owner,
        coordinates.repository
      );
    } catch (error) {
      if (error instanceof GitHubRateLimitError) {
        const headers = error.retryAfterMs === undefined
          ? undefined
          : { "Retry-After": String(Math.ceil(error.retryAfterMs / 1_000)) };
        return NextResponse.json(
          { error: "GitHub API rate limit reached. Wait before trying again." },
          { status: 429, headers }
        );
      }
      if (error instanceof GitHubApiError) {
        if (error.status === 404) {
          return NextResponse.json(
            { error: "Repository not found or inaccessible. Private repositories require a configured GitHub token with access." },
            { status: 404 }
          );
        }
        if (error.status === 401) {
          return NextResponse.json(
            { error: "GitHub authentication failed. The configured GitHub token may be invalid or expired." },
            { status: 502 }
          );
        }
        if (error.status === 403) {
          return NextResponse.json(
            { error: "GitHub denied access. Check the configured token's repository permissions." },
            { status: 403 }
          );
        }
        if (error.status === 400 || error.status === 422) {
          return NextResponse.json(
            { error: "GitHub rejected the repository URL. Check the owner and repository name." },
            { status: 400 }
          );
        }
        if (error.status >= 500) {
          return NextResponse.json(
            { error: "GitHub is temporarily unavailable. Please try again." },
            { status: 502 }
          );
        }
        return NextResponse.json(
          { error: "GitHub rejected the repository lookup. Check the URL and repository access." },
          { status: 502 }
        );
      }
      if (error instanceof GitHubNetworkError) {
        return NextResponse.json(
          { error: "Could not reach GitHub. Check the connection and try again." },
          { status: 503 }
        );
      }
      if (error instanceof GitHubResponseError) {
        return NextResponse.json(
          { error: "GitHub returned an unexpected repository response. Please try again." },
          { status: 502 }
        );
      }
      throw error;
    }

    const { data: existingRepository, error: lookupError } = await supabase
      .from("repositories")
      .select("id")
      .eq("owner", githubData.owner.login)
      .eq("name", githubData.name)
      .limit(1)
      .maybeSingle();

    if (lookupError) {
      console.error("Failed to check for an existing repository", {
        errorCode: lookupError.code,
      });
      return NextResponse.json({ error: "Failed to check repository registration" }, { status: 500 });
    }
    if (existingRepository) {
      return NextResponse.json(
        { error: "This GitHub repository is already registered" },
        { status: 409 }
      );
    }

    const { data, error } = await supabase
      .from("repositories")
      .insert({
        name: githubData.name,
        github_url: githubData.html_url,
        owner: githubData.owner.login,
        default_branch: githubData.default_branch,
        status: "pending",
      })
      .select()
      .single();

    if (error) {
      console.error("Failed to save repository", { errorCode: error.code });
      if (error.code === "23505") {
        return NextResponse.json(
          { error: "This GitHub repository is already registered" },
          { status: 409 }
        );
      }

      return NextResponse.json(
        { error: "Failed to save repository" },
        { status: 500 }
      );
    }

    return NextResponse.json({
      message: "Repository imported successfully",
      repository: data,
    });
  } catch (error) {
    console.error("Repository import failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });

    return NextResponse.json(
      { error: "Something went wrong" },
      { status: 500 }
    );
  }
}
