import { createRequire } from "node:module";

interface HermesParserOptions {
  babel: boolean;
  flow: "all";
  sourceType: "unambiguous";
  sourceFilename: string;
}

interface HermesParserModule {
  parse(sourceCode: string, options: HermesParserOptions): unknown;
}

const hermesParser = createRequire(import.meta.url)(
  "hermes-parser"
) as HermesParserModule;

export function parseFlowSourceFile(
  sourceCode: string,
  filePath: string
): unknown {
  return hermesParser.parse(sourceCode, {
    babel: true,
    flow: "all",
    sourceType: "unambiguous",
    sourceFilename: filePath,
  });
}
