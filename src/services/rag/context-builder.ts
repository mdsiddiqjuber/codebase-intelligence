import type {
  CitationSource,
  ContextBuildResult,
  ContextBuilderInput,
  RetrievedSource,
} from "./types";

const DEFAULT_MAX_CONTEXT_CHARS = 12_000;
const CONTEXT_SEPARATOR = "\n\n";

export function buildContext({
  retrieval,
  options,
}: ContextBuilderInput): ContextBuildResult {
  const maxContextChars = options?.maxContextChars ?? DEFAULT_MAX_CONTEXT_CHARS;

  if (!Number.isInteger(maxContextChars) || maxContextChars < 1) {
    throw new RangeError("maxContextChars must be a positive integer");
  }

  const seenChunks = new Set<string>();
  const contextParts: string[] = [];
  const sources: CitationSource[] = [];
  let contextLength = 0;

  for (const source of retrieval.sources) {
    const deduplicationKey = getDeduplicationKey(source);
    if (seenChunks.has(deduplicationKey)) {
      continue;
    }
    seenChunks.add(deduplicationKey);

    const index = sources.length + 1;
    const formattedSource = formatSource(source, index);
    const separatorLength = contextParts.length > 0 ? CONTEXT_SEPARATOR.length : 0;
    const addedLength = separatorLength + formattedSource.length;

    if (contextLength + addedLength > maxContextChars) {
      continue;
    }

    contextParts.push(formattedSource);
    contextLength += addedLength;
    sources.push(toCitationSource(source, index));
  }

  return {
    query: retrieval.query,
    repositoryId: retrieval.repositoryId,
    context: contextParts.join(CONTEXT_SEPARATOR),
    sources,
  };
}

function getDeduplicationKey(source: RetrievedSource): string {
  return JSON.stringify([
    source.repositoryId,
    source.filePath,
    source.language,
    source.symbolName,
    source.symbolType,
    source.content,
    source.startLine,
    source.endLine,
  ]);
}

function formatSource(source: RetrievedSource, index: number): string {
  return [
    `[Source ${index}]`,
    `File: ${source.filePath}`,
    `Symbol: ${source.symbolName} (${source.symbolType})`,
    `Lines: ${source.startLine}-${source.endLine}`,
    `Language: ${source.language}`,
    "Code:",
    source.content,
    `[End Source ${index}]`,
  ].join("\n");
}

function toCitationSource(
  source: RetrievedSource,
  index: number
): CitationSource {
  return {
    index,
    filePath: source.filePath,
    startLine: source.startLine,
    endLine: source.endLine,
    symbolName: source.symbolName,
    symbolType: source.symbolType,
    score: source.score,
  };
}
