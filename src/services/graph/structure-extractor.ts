import type { Node } from "web-tree-sitter";

import type { CodeChunk } from "@/types/code-chunk";
import type {
  ExtractedCall,
  ExtractedExport,
  ExtractedFileStructure,
  ExtractedImport,
  ExtractedImportSpecifier,
  ExtractedReference,
  ExtractedSymbol,
  StructuralNodeType,
} from "@/types/structural-graph";

interface ExtractContext {
  filePath: string;
  language: string;
  sourceCode: string;
}

const SYMBOL_NODE_TYPES: Record<string, Exclude<StructuralNodeType, "file">> = {
  function_declaration: "function",
  class_declaration: "class",
  method_definition: "method",
  interface_declaration: "interface",
  type_alias_declaration: "type",
  enum_declaration: "enum",
};

/** Extract symbols, imports, exports, calls, and references from an existing Tree-sitter AST. */
export function extractFileStructure(
  rootNode: Node,
  context: ExtractContext
): ExtractedFileStructure {
  const symbols: ExtractedSymbol[] = [];
  const imports: ExtractedImport[] = [];
  const exports: ExtractedExport[] = [];
  const calls: ExtractedCall[] = [];
  const references: ExtractedReference[] = [];

  const classStack: string[] = [];
  const callableStack: string[] = [];

  function currentCallable(): string | null {
    return callableStack.length > 0
      ? callableStack[callableStack.length - 1]
      : null;
  }

  function visit(node: Node, isDirectExport = false, isDefaultExport = false) {
    if (node.type === "import_statement") {
      const parsed = parseImportStatement(node);
      if (parsed) {
        imports.push(parsed);
      }
      return;
    }

    if (node.type === "export_statement") {
      const hasDefault = hasChildToken(node, "default");
      const exportClause = node.namedChildren.find(
        (child) => child.type === "export_clause"
      );
      if (exportClause) {
        for (const spec of exportClause.namedChildren) {
          if (spec.type === "export_specifier") {
            const nameNode = spec.childForFieldName("name");
            const aliasNode = spec.childForFieldName("alias");
            if (nameNode) {
              exports.push({
                localName: nameNode.text,
                exportedName: aliasNode?.text ?? nameNode.text,
                isDefault: false,
              });
            }
          }
        }
      }

      for (const child of node.namedChildren) {
        if (child.type !== "export_clause") {
          visit(child, true, hasDefault);
        }
      }
      return;
    }

    const mappedType = SYMBOL_NODE_TYPES[node.type];
    if (mappedType) {
      const nameNode = node.childForFieldName("name");
      const name = nameNode?.text ?? "anonymous";
      const parentClassName =
        mappedType === "method" && classStack.length > 0
          ? classStack[classStack.length - 1]
          : null;
      const qualifiedName = parentClassName ? `${parentClassName}.${name}` : name;

      symbols.push({
        nodeType: mappedType,
        name,
        qualifiedName,
        parentClassName,
        exported: isDirectExport,
        startLine: node.startPosition.row + 1,
        endLine: node.endPosition.row + 1,
      });

      if (isDirectExport) {
        exports.push({
          exportedName: isDefaultExport ? "default" : name,
          localName: name,
          isDefault: isDefaultExport,
        });
      }

      const pushedClass = mappedType === "class";
      const pushedCallable = mappedType === "function" || mappedType === "method";
      if (pushedClass) classStack.push(name);
      if (pushedCallable) callableStack.push(qualifiedName);

      for (const child of node.namedChildren) {
        if (child !== nameNode) {
          visit(child, false, false);
        }
      }

      if (pushedCallable) callableStack.pop();
      if (pushedClass) classStack.pop();
      return;
    }

    if (node.type === "call_expression") {
      const fnNode = node.childForFieldName("function");
      if (fnNode) {
        const parsedCall = parseCallTarget(fnNode);
        if (parsedCall) {
          calls.push({
            calleeName: parsedCall.calleeName,
            receiverName: parsedCall.receiverName,
            callerQualifiedName: currentCallable(),
            startLine: node.startPosition.row + 1,
            endLine: node.endPosition.row + 1,
          });
        }
      }
    } else if (node.type === "new_expression") {
      const ctorNode = node.childForFieldName("constructor");
      if (ctorNode?.type === "identifier") {
        references.push({
          targetName: ctorNode.text,
          sourceQualifiedName: currentCallable(),
          kind: "new",
          startLine: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
        });
      }
    } else if (node.type === "type_identifier") {
      const parentType = node.parent?.type ?? "";
      const kind =
        parentType === "extends_clause" || parentType === "extends_type_clause"
          ? "extends"
          : parentType === "implements_clause"
            ? "implements"
            : "type";
      references.push({
        targetName: node.text,
        sourceQualifiedName:
          currentCallable() ??
          (classStack.length > 0 ? classStack[classStack.length - 1] : null),
        kind,
        startLine: node.startPosition.row + 1,
        endLine: node.endPosition.row + 1,
      });
    }

    for (const child of node.namedChildren) {
      visit(child, false, false);
    }
  }

  visit(rootNode);

  return {
    filePath: context.filePath,
    language: context.language,
    lineCount: countLines(context.sourceCode),
    symbols,
    imports,
    exports,
    calls,
    references,
  };
}

/** Fallback structure extraction when Hermes parses a Flow/JS file without a Tree-sitter AST. */
export function extractFallbackFileStructure(
  chunks: readonly CodeChunk[],
  context: ExtractContext
): ExtractedFileStructure {
  const symbols: ExtractedSymbol[] = [];
  for (const chunk of chunks) {
    if (
      chunk.symbolType === "function" ||
      chunk.symbolType === "class" ||
      chunk.symbolType === "method" ||
      chunk.symbolType === "interface" ||
      chunk.symbolType === "type"
    ) {
      symbols.push({
        nodeType: chunk.symbolType,
        name: chunk.symbolName,
        qualifiedName: chunk.symbolName,
        parentClassName: null,
        exported: false,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
      });
    }
  }

  return {
    filePath: context.filePath,
    language: context.language,
    lineCount: countLines(context.sourceCode),
    symbols,
    imports: [],
    exports: [],
    calls: [],
    references: [],
  };
}

function parseImportStatement(node: Node): ExtractedImport | null {
  const sourceNode = node.childForFieldName("source");
  if (!sourceNode) return null;

  const specifier = stripQuotes(sourceNode.text);
  if (!specifier) return null;

  const specifiers: ExtractedImportSpecifier[] = [];
  const clause = node.namedChildren.find(
    (child) => child.type === "import_clause"
  );

  if (clause) {
    for (const child of clause.namedChildren) {
      if (child.type === "identifier") {
        specifiers.push({
          importedName: "default",
          localName: child.text,
          kind: "default",
        });
      } else if (child.type === "namespace_import") {
        const idNode = child.namedChildren.find((c) => c.type === "identifier");
        if (idNode) {
          specifiers.push({
            importedName: "*",
            localName: idNode.text,
            kind: "namespace",
          });
        }
      } else if (child.type === "named_imports") {
        for (const spec of child.namedChildren) {
          if (spec.type === "import_specifier") {
            const nameNode = spec.childForFieldName("name");
            const aliasNode = spec.childForFieldName("alias");
            if (nameNode) {
              specifiers.push({
                importedName: nameNode.text,
                localName: aliasNode?.text ?? nameNode.text,
                kind: "named",
              });
            }
          }
        }
      }
    }
  }

  return {
    specifier,
    specifiers,
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
  };
}

function parseCallTarget(
  fnNode: Node
): { calleeName: string; receiverName: string | null } | null {
  if (fnNode.type === "identifier") {
    return { calleeName: fnNode.text, receiverName: null };
  }

  if (fnNode.type === "member_expression") {
    const objectNode = fnNode.childForFieldName("object");
    const propertyNode = fnNode.childForFieldName("property");
    if (!propertyNode) return null;

    if (objectNode?.type === "this") {
      return { calleeName: propertyNode.text, receiverName: "this" };
    }

    if (objectNode?.type === "identifier") {
      return { calleeName: propertyNode.text, receiverName: objectNode.text };
    }
  }

  return null;
}

function hasChildToken(node: Node, token: string): boolean {
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child && child.type === token) {
      return true;
    }
  }
  return false;
}

function stripQuotes(raw: string): string {
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    return raw.slice(1, -1);
  }
  return raw;
}

function countLines(sourceCode: string): number {
  if (sourceCode.length === 0) return 1;
  return sourceCode.split(/\r?\n/).length;
}
