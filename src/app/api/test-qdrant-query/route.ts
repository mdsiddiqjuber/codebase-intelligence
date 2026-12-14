import { NextResponse } from "next/server";

import { searchCodebase } from "@/services/vector/search";

export const runtime = "nodejs";

export async function GET() {
  try {
    const query = "Where is authentication handled?";

    const points = await searchCodebase({
      repositoryId: "8b453b52-d1e4-4eb9-a4dd-63e42a75af3e",
      query,
      limit: 5,
    });

    return NextResponse.json({
      success: true,
      points,
    });
  } catch (error) {
    console.error(
      "Qdrant query test failed:",
      error
    );

    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Unknown error",
      },
      { status: 500 }
    );
  }
}
