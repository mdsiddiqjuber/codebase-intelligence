import type { CitationSource } from "@/services/rag/types";

export type AnswerSegment =
  | { type: "text"; text: string }
  | {
      type: "citation";
      label: string;
      index: number;
      source: CitationSource | null;
    };

const SOURCE_CITATION_PATTERN = /(\[Source ([1-9]\d*)\])/g;

/** Split an answer into plain text and clickable [Source N] segments. */
export function parseAnswerSegments(
  answer: string,
  sources: readonly CitationSource[]
): AnswerSegment[] {
  const sourceByIndex = new Map<number, CitationSource>();
  for (const source of sources) {
    sourceByIndex.set(source.index, source);
  }

  const segments: AnswerSegment[] = [];
  let lastIndex = 0;

  for (const match of answer.matchAll(SOURCE_CITATION_PATTERN)) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      segments.push({
        type: "text",
        text: answer.slice(lastIndex, matchIndex),
      });
    }

    const label = match[1];
    const index = Number(match[2]);
    segments.push({
      type: "citation",
      label,
      index,
      source: sourceByIndex.get(index) ?? null,
    });

    lastIndex = matchIndex + label.length;
  }

  if (lastIndex < answer.length) {
    segments.push({
      type: "text",
      text: answer.slice(lastIndex),
    });
  }

  return segments;
}
