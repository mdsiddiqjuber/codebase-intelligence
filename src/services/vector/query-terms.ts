export interface CodeChunkPayload {
  repositoryId: string;
  generationId?: string;
  filePath: string;
  language: string;
  symbolName: string;
  symbolType: string;
  content: string;
  startLine: number;
  endLine: number;
}

export interface QuerySignals {
  keywords: string[];
  identifiers: string[];
  filePathHints: string[];
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "call",
  "called",
  "class",
  "code",
  "define",
  "defined",
  "do",
  "does",
  "explain",
  "file",
  "files",
  "find",
  "for",
  "from",
  "function",
  "functions",
  "how",
  "implemented",
  "in",
  "into",
  "is",
  "it",
  "its",
  "located",
  "method",
  "methods",
  "of",
  "on",
  "or",
  "show",
  "that",
  "the",
  "this",
  "to",
  "used",
  "uses",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "with",
  "work",
  "works",
]);

const FILE_PATH_PATTERN = /(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+|[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|sql|md|css)\b/g;
const IDENTIFIER_PATTERN = /[A-Za-z_$][A-Za-z0-9_$]*/g;

export function parseCodeChunkPayload(
  payload: Record<string, unknown> | null | undefined
): CodeChunkPayload | null {
  if (!payload) {
    return null;
  }

  if (
    typeof payload.repositoryId !== "string" ||
    typeof payload.filePath !== "string" ||
    typeof payload.language !== "string" ||
    typeof payload.symbolName !== "string" ||
    typeof payload.symbolType !== "string" ||
    typeof payload.content !== "string" ||
    typeof payload.startLine !== "number" ||
    typeof payload.endLine !== "number"
  ) {
    return null;
  }

  return {
    repositoryId: payload.repositoryId,
    ...(typeof payload.generationId === "string"
      ? { generationId: payload.generationId }
      : {}),
    filePath: payload.filePath,
    language: payload.language,
    symbolName: payload.symbolName,
    symbolType: payload.symbolType,
    content: payload.content,
    startLine: payload.startLine,
    endLine: payload.endLine,
  };
}

export function buildRepositoryGenerationFilter(
  repositoryId: string,
  generationId: string | null
) {
  return [
    {
      key: "repositoryId",
      match: {
        value: repositoryId,
      },
    },
    generationId
      ? { key: "generationId", match: { value: generationId } }
      // Before the first generation activation, existing indexed points
      // are the repository's legacy active generation.
      : { is_empty: { key: "generationId" } },
  ];
}

export function extractQuerySignals(query: string): QuerySignals {
  const trimmed = query.trim();
  if (!trimmed) {
    return { keywords: [], identifiers: [], filePathHints: [] };
  }

  const filePathHints = Array.from(
    new Set(
      (trimmed.match(FILE_PATH_PATTERN) ?? [])
        .map((match) => match.replace(/^[./]+/, ""))
        .filter((match) => match.length >= 3)
    )
  );

  const rawIdentifiers = trimmed.match(IDENTIFIER_PATTERN) ?? [];
  const identifiers: string[] = [];
  const keywords: string[] = [];
  const seenIdentifiers = new Set<string>();
  const seenKeywords = new Set<string>();

  for (const hint of filePathHints) {
    if (!seenKeywords.has(hint)) {
      seenKeywords.add(hint);
      keywords.push(hint);
    }
  }

  for (const token of rawIdentifiers) {
    const lower = token.toLowerCase();
    if (token.length < 2 || STOP_WORDS.has(lower)) {
      continue;
    }

    if (!seenKeywords.has(token)) {
      seenKeywords.add(token);
      keywords.push(token);
    }

    const looksLikeCodeIdentifier =
      /[A-Z]/.test(token.slice(1)) ||
      token.includes("_") ||
      token.includes("$") ||
      /^[A-Z][a-z0-9]+[A-Z]/.test(token) ||
      identifiers.length === 0;

    if (looksLikeCodeIdentifier && !seenIdentifiers.has(token)) {
      seenIdentifiers.add(token);
      identifiers.push(token);
    }
  }

  return {
    keywords: keywords.slice(0, 12),
    identifiers: identifiers.slice(0, 8),
    filePathHints: filePathHints.slice(0, 4),
  };
}
