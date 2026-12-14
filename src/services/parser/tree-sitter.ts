import { Parser } from "web-tree-sitter";
import path from "path";
import { detectLanguage } from "./language-detector";
import { loadLanguage } from "./language-loader";

let parserInitPromise: Promise<void> | null = null;

async function initializeParser() {
  if (!parserInitPromise) {
    parserInitPromise = Parser.init({
      locateFile: () =>
        path.join(
          process.cwd(),
          "node_modules/web-tree-sitter/web-tree-sitter.wasm"
        ),
    });
  }

  await parserInitPromise;
}

export async function parseSourceFile(
  sourceCode: string,
  filePath: string
) {
  const language = detectLanguage(filePath);

  if (!language) {
    throw new Error(
      `Unsupported file type: ${filePath}`
    );
  }

  let parser: Parser | null = null;

  try {
    await initializeParser();
    parser = new Parser();

    const treeSitterLanguage = await loadLanguage(language);
    parser.setLanguage(treeSitterLanguage);

    const tree = parser.parse(sourceCode);

    if (!tree) {
      throw new Error(`Tree-sitter returned no syntax tree for ${filePath}`);
    }

    if (tree.rootNode.type === "ERROR" || tree.rootNode.hasError) {
      tree.delete();
      throw new TreeSitterSyntaxError(filePath, language);
    }

    return tree;
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) {
      throw new TreeSitterRuntimeError(language, error);
    }

    throw error;
  } finally {
    parser?.delete();
  }
}

export class TreeSitterRuntimeError extends Error {
  constructor(language: string, cause: WebAssembly.RuntimeError) {
    super(
      `Tree-sitter WASM runtime failed while parsing ${language}.`,
      { cause }
    );
    this.name = "TreeSitterRuntimeError";
  }
}

export class TreeSitterSyntaxError extends SyntaxError {
  constructor(filePath: string, language: string) {
    super(
      `Tree-sitter could not parse ${filePath} as ${language}; the syntax tree contains errors.`
    );
    this.name = "TreeSitterSyntaxError";
  }
}
