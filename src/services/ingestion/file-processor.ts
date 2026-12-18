import { fetchSourceFile } from "@/services/repository/source-fetcher";
import { parseSourceFile } from "@/services/parser/tree-sitter";
import {
  TreeSitterRuntimeError,
  TreeSitterSyntaxError,
} from "@/services/parser/tree-sitter";
import {
  extractCodeChunks,
  extractFlowCodeChunks,
} from "@/services/parser/code-chunker";
import {
  extractFallbackFileStructure,
  extractFileStructure,
} from "@/services/graph/structure-extractor";
import { detectLanguage } from "@/services/parser/language-detector";
import { parseFlowSourceFile } from "@/services/parser/flow-parser";
import type { CodeChunk } from "@/types/code-chunk";
import type { ExtractedFileStructure } from "@/types/structural-graph";

export interface RepositoryFile {
  path: string;
  sha: string;
}

export interface ProcessFileOptions {
  repositoryId: string;
  generationId?: string;
  owner: string;
  repo: string;
}

export async function processRepositoryFile(
  file: RepositoryFile,
  options: ProcessFileOptions
): Promise<CodeChunk[]> {
  const sourceCode = await fetchSourceFile(
    options.owner,
    options.repo,
    file.sha,
    file.path
  );

  return processRepositorySourceFile(sourceCode, file, options);
}

export async function processRepositorySourceFile(
  sourceCode: string,
  file: RepositoryFile,
  options: ProcessFileOptions
): Promise<CodeChunk[]> {
  const { chunks } = await processRepositorySourceFileWithStructure(
    sourceCode,
    file,
    options
  );
  return chunks;
}

export async function processRepositorySourceFileWithStructure(
  sourceCode: string,
  file: RepositoryFile,
  options: ProcessFileOptions
): Promise<{ chunks: CodeChunk[]; structure: ExtractedFileStructure }> {

  const language = detectLanguage(file.path, sourceCode);

  if (!language) {
    throw new Error(
      `Unsupported file type: ${file.path}`
    );
  }

  if (language === "flow") {
    const chunks = extractWithHermes(sourceCode, file.path, options.repositoryId, language, undefined, options.generationId);
    return {
      chunks,
      structure: extractFallbackFileStructure(chunks, {
        filePath: file.path,
        language,
        sourceCode,
      }),
    };
  }

  let tree;
  try {
    tree = await parseSourceFile(sourceCode, file.path);
  } catch (error) {
    if (language === "javascript" && error instanceof TreeSitterSyntaxError) {
      const chunks = extractWithHermes(
        sourceCode,
        file.path,
        options.repositoryId,
        language,
        error,
        options.generationId
      );
      return {
        chunks,
        structure: extractFallbackFileStructure(chunks, {
          filePath: file.path,
          language,
          sourceCode,
        }),
      };
    }

    if (error instanceof TreeSitterRuntimeError) {
      throw error;
    }
    throw new SourceParseError(file.path, error);
  }

  try {
    const chunks = extractCodeChunks(tree.rootNode, {
      repositoryId: options.repositoryId,
      generationId: options.generationId,
      filePath: file.path,
      language,
      sourceCode,
    });
    const structure = extractFileStructure(tree.rootNode, {
      filePath: file.path,
      language,
      sourceCode,
    });
    return { chunks, structure };
  } finally {
    tree.delete();
  }
}

function extractWithHermes(
  sourceCode: string,
  filePath: string,
  repositoryId: string,
  language: string,
  treeSitterError?: TreeSitterSyntaxError,
  generationId?: string
): CodeChunk[] {
  try {
    const ast = parseFlowSourceFile(sourceCode, filePath);
    return extractFlowCodeChunks(ast, {
      repositoryId,
      generationId,
      filePath,
      language,
      sourceCode,
    });
  } catch (error) {
    throw new SourceParseError(
      filePath,
      treeSitterError
        ? new AggregateError(
            [treeSitterError, error],
            "Tree-sitter and Hermes both rejected the source file"
          )
        : error
    );
  }
}

export class SourceParseError extends Error {
  constructor(filePath: string, cause: unknown) {
    super(`Failed to parse source file ${filePath}.`, { cause });
    this.name = "SourceParseError";
  }
}
