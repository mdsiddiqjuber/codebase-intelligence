import { createHash } from "crypto";
import type { Node } from "web-tree-sitter";

import type {
  CodeChunk,
  CodeSymbolType,
} from "@/types/code-chunk";

interface ChunkContext {
  repositoryId: string;
  generationId?: string;
  filePath: string;
  language: string;
  sourceCode: string;
}

export function extractCodeChunks(
  rootNode: Node,
  context: ChunkContext
): CodeChunk[] {
  const chunks: CodeChunk[] = [];

  function visit(node: Node) {
    const symbol = getSymbolInfo(node);

    if (symbol) {
      chunks.push({
        id: createChunkId(context, symbol.name, symbol.type, node.startPosition.row + 1, node.endPosition.row + 1, node.text),
        repositoryId: context.repositoryId,
        ...(context.generationId ? { generationId: context.generationId } : {}),
        filePath: context.filePath,
        language: context.language,
        symbolName: symbol.name,
        symbolType: symbol.type,
        content: node.text,
        startLine: node.startPosition.row + 1,
        endLine: node.endPosition.row + 1,
      });
    }

    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);

      if (child) {
        visit(child);
      }
    }
  }

  visit(rootNode);

  return chunks;
}

export function extractFlowCodeChunks(
  ast: unknown,
  context: ChunkContext
): CodeChunk[] {
  const chunks: CodeChunk[] = [];

  function visit(value: unknown) {
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item);
      }
      return;
    }

    if (typeof value !== "object" || value === null) {
      return;
    }

    const node = value as Record<string, unknown>;
    const symbol = getFlowSymbolInfo(node);

    if (symbol) {
      const start = node.start;
      const end = node.end;
      const startLine = getFlowNodeLine(node, "start");
      const endLine = getFlowNodeLine(node, "end");

      if (
        typeof start === "number" &&
        typeof end === "number" &&
        startLine !== null &&
        endLine !== null
      ) {
        chunks.push({
          id: createChunkId(context, symbol.name, symbol.type, startLine, endLine, context.sourceCode.slice(start, end)),
          repositoryId: context.repositoryId,
          ...(context.generationId ? { generationId: context.generationId } : {}),
          filePath: context.filePath,
          language: context.language,
          symbolName: symbol.name,
          symbolType: symbol.type,
          content: context.sourceCode.slice(start, end),
          startLine,
          endLine,
        });
      }
    }

    for (const child of Object.values(node)) {
      visit(child);
    }
  }

  visit(ast);
  return chunks;
}

function getSymbolInfo(
  node: Node
): { name: string; type: CodeSymbolType } | null {
  switch (node.type) {
    case "function_declaration":
      return {
        name: getChildName(node),
        type: "function",
      };

    case "class_declaration":
      return {
        name: getChildName(node),
        type: "class",
      };

    case "interface_declaration":
      return {
        name: getChildName(node),
        type: "interface",
      };

    case "type_alias_declaration":
    case "opaque_type":
      return {
        name: getChildName(node),
        type: "type",
      };

    case "method_definition":
      return {
        name: getChildName(node),
        type: "method",
      };

    default:
      return null;
  }
}

function getChildName(node: Node): string {
  const nameNode =
    node.childForFieldName("name");

  return nameNode?.text ?? "anonymous";
}

function getFlowSymbolInfo(
  node: Record<string, unknown>
): { name: string; type: CodeSymbolType } | null {
  switch (node.type) {
    case "FunctionDeclaration":
    case "DeclareFunction":
      return { name: getFlowNodeName(node.id), type: "function" };

    case "DeclareVariable":
      return { name: getFlowNodeName(node.id), type: "variable" };

    case "ClassDeclaration":
    case "DeclareClass":
      return { name: getFlowNodeName(node.id), type: "class" };

    case "InterfaceDeclaration":
    case "DeclareInterface":
      return { name: getFlowNodeName(node.id), type: "interface" };

    case "TypeAlias":
    case "OpaqueType":
    case "DeclareTypeAlias":
      return { name: getFlowNodeName(node.id), type: "type" };

    case "ClassMethod":
    case "ClassPrivateMethod":
    case "ObjectMethod":
      return { name: getFlowNodeName(node.key), type: "method" };

    default:
      return null;
  }
}

function getFlowNodeName(value: unknown): string {
  if (typeof value === "object" && value !== null) {
    const node = value as Record<string, unknown>;
    if (typeof node.name === "string") {
      return node.name;
    }
    if (typeof node.value === "string") {
      return node.value;
    }
    if (typeof node.id === "object" && node.id !== null) {
      const privateId = (node.id as Record<string, unknown>).name;
      if (typeof privateId === "string") {
        return privateId;
      }
    }
  }

  return "anonymous";
}

function getFlowNodeLine(
  node: Record<string, unknown>,
  position: "start" | "end"
): number | null {
  const location = node.loc;
  if (typeof location !== "object" || location === null) {
    return null;
  }

  const point = (location as Record<string, unknown>)[position];
  if (typeof point !== "object" || point === null) {
    return null;
  }

  const line = (point as Record<string, unknown>).line;
  return typeof line === "number" ? line : null;
}

function createChunkId(
  context: ChunkContext,
  symbolName: string,
  symbolType: CodeSymbolType,
  startLine: number,
  endLine: number,
  content: string
): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([
      context.repositoryId,
      context.filePath,
      symbolName,
      symbolType,
      startLine,
      endLine,
      content,
      ...(context.generationId ? [context.generationId] : []),
    ]))
    .digest("hex");

  const variant = ((parseInt(digest[16], 16) & 0x3) | 0x8).toString(16);
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-${variant}${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}
