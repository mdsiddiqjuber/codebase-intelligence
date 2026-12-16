export type SupportedLanguage =
  | "typescript"
  | "tsx"
  | "javascript"
  | "flow";

export function detectLanguage(
  filePath: string,
  sourceCode?: string
): SupportedLanguage | null {
  const extension = filePath
    .toLowerCase()
    .split(".")
    .pop();

  switch (extension) {
    case "ts":
      return "typescript";

    case "tsx":
      return "tsx";

    case "js":
      return sourceCode && hasFlowPragma(sourceCode)
        ? "flow"
        : "javascript";

    case "jsx":
      return sourceCode && hasFlowPragma(sourceCode)
        ? "flow"
        : "javascript";

    default:
      return null;
  }
}

function hasFlowPragma(sourceCode: string): boolean {
  const leadingComments = sourceCode.match(
    /^(?:\s*(?:\/\/[^\r\n]*|\/\*[\s\S]*?\*\/))*/
  )?.[0] ?? "";

  return /@flow\b/.test(leadingComments);
}
