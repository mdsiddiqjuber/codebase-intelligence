import path from "node:path";

import type {
  ExtractedCall,
  ExtractedExport,
  ExtractedImport,
  ExtractedReference,
  PersistedStructuralNode,
  ResolvedStructuralEdgeInput,
} from "@/types/structural-graph";

const RESOLUTION_EXTENSIONS = [
  "",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  "/index.ts",
  "/index.tsx",
  "/index.js",
  "/index.jsx",
];

interface FileMetadata {
  imports?: ExtractedImport[];
  exports?: ExtractedExport[];
  calls?: ExtractedCall[];
  references?: ExtractedReference[];
}

/** Resolve a TypeScript/JavaScript module specifier against known repository file paths. */
export function resolveModuleImportPath(
  sourceFilePath: string,
  specifier: string,
  knownFilePaths: ReadonlySet<string>
): string | null {
  let baseCandidate: string | null = null;

  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const sourceDir = path.posix.dirname(sourceFilePath);
    baseCandidate = path.posix.normalize(path.posix.join(sourceDir, specifier));
  } else if (specifier.startsWith("@/")) {
    baseCandidate = path.posix.normalize(`src/${specifier.slice(2)}`);
  } else {
    return null;
  }

  const candidates = buildPathCandidates(baseCandidate);
  for (const candidate of candidates) {
    if (knownFilePaths.has(candidate)) {
      return candidate;
    }
  }

  return null;
}

function buildPathCandidates(baseCandidate: string): string[] {
  const candidates: string[] = [];

  for (const ext of RESOLUTION_EXTENSIONS) {
    candidates.push(`${baseCandidate}${ext}`);
  }

  // TypeScript ESM convention: import "./foo.js" resolves to "./foo.ts" or "./foo.tsx".
  if (baseCandidate.endsWith(".js") || baseCandidate.endsWith(".jsx")) {
    const stem = baseCandidate.replace(/\.(js|jsx)$/, "");
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  }

  return candidates;
}

/** Deterministically resolve CONTAINS, IMPORTS, CALLS, and REFERENCES edges across persisted nodes. */
export function resolveRepositoryGraphEdges(
  nodes: readonly PersistedStructuralNode[]
): ResolvedStructuralEdgeInput[] {
  if (nodes.length === 0) return [];

  const fileNodes = new Map<string, PersistedStructuralNode>();
  const symbolsByFile = new Map<string, PersistedStructuralNode[]>();

  for (const node of nodes) {
    if (node.node_type === "file") {
      fileNodes.set(node.file_path, node);
    } else {
      const list = symbolsByFile.get(node.file_path) ?? [];
      list.push(node);
      symbolsByFile.set(node.file_path, list);
    }
  }

  const knownFilePaths = new Set(fileNodes.keys());
  const edges: ResolvedStructuralEdgeInput[] = [];
  const seenEdgeKeys = new Set<string>();

  const addEdge = (edge: ResolvedStructuralEdgeInput) => {
    const key = `${edge.source_node_id}|${edge.target_node_id}|${edge.relationship_type}|${edge.source_file_path}|${edge.start_line}|${edge.end_line}`;
    if (seenEdgeKeys.has(key)) return;
    seenEdgeKeys.add(key);
    edges.push(edge);
  };

  // Index exported symbols per file for reliable cross-file resolution.
  const exportedByFile = new Map<string, Map<string, PersistedStructuralNode>>();
  for (const [filePath, fileNode] of fileNodes.entries()) {
    const fileSymbols = symbolsByFile.get(filePath) ?? [];
    const fileMeta = (fileNode.metadata ?? {}) as FileMetadata;
    const exportMap = new Map<string, PersistedStructuralNode>();

    for (const sym of fileSymbols) {
      if (sym.metadata?.exported === true && sym.node_type !== "method") {
        exportMap.set(sym.name, sym);
      }
    }

    for (const exp of fileMeta.exports ?? []) {
      const match = findUniqueSymbolByName(fileSymbols, exp.localName);
      if (match) {
        exportMap.set(exp.isDefault ? "default" : exp.exportedName, match);
      }
    }

    exportedByFile.set(filePath, exportMap);
  }

  for (const [filePath, fileNode] of fileNodes.entries()) {
    const fileSymbols = symbolsByFile.get(filePath) ?? [];
    const fileMeta = (fileNode.metadata ?? {}) as FileMetadata;

    const classesByName = new Map<string, PersistedStructuralNode>();
    const callableByQualified = new Map<string, PersistedStructuralNode>();
    const symbolByNameCounts = new Map<string, PersistedStructuralNode[]>();

    for (const sym of fileSymbols) {
      const byName = symbolByNameCounts.get(sym.name) ?? [];
      byName.push(sym);
      symbolByNameCounts.set(sym.name, byName);

      if (sym.node_type === "class") {
        classesByName.set(sym.name, sym);
      }
      if (sym.node_type === "function" || sym.node_type === "method") {
        if (sym.qualified_name) {
          callableByQualified.set(sym.qualified_name, sym);
        }
      }
    }

    // 1. CONTAINS edges: file -> top-level symbols, class -> methods.
    for (const sym of fileSymbols) {
      const parentClassName =
        typeof sym.metadata?.parentClassName === "string"
          ? sym.metadata.parentClassName
          : null;

      if (sym.node_type === "method" && parentClassName) {
        const classNode = classesByName.get(parentClassName);
        if (classNode) {
          addEdge({
            repository_id: fileNode.repository_id,
            generation_id: fileNode.generation_id,
            source_node_id: classNode.id,
            target_node_id: sym.id,
            relationship_type: "CONTAINS",
            source_file_path: filePath,
            start_line: sym.start_line,
            end_line: sym.end_line,
            metadata: {},
          });
          continue;
        }
      }

      addEdge({
        repository_id: fileNode.repository_id,
        generation_id: fileNode.generation_id,
        source_node_id: fileNode.id,
        target_node_id: sym.id,
        relationship_type: "CONTAINS",
        source_file_path: filePath,
        start_line: sym.start_line,
        end_line: sym.end_line,
        metadata: {},
      });
    }

    // 2. IMPORTS edges & local import binding table.
    const importedSymbolBindings = new Map<string, PersistedStructuralNode>();
    const namespaceImportFiles = new Map<string, string>();

    for (const imp of fileMeta.imports ?? []) {
      const resolvedPath = resolveModuleImportPath(
        filePath,
        imp.specifier,
        knownFilePaths
      );
      if (!resolvedPath) continue;

      const targetFileNode = fileNodes.get(resolvedPath);
      if (!targetFileNode) continue;

      addEdge({
        repository_id: fileNode.repository_id,
        generation_id: fileNode.generation_id,
        source_node_id: fileNode.id,
        target_node_id: targetFileNode.id,
        relationship_type: "IMPORTS",
        source_file_path: filePath,
        start_line: imp.startLine,
        end_line: imp.endLine,
        metadata: { specifier: imp.specifier },
      });

      const targetExports = exportedByFile.get(resolvedPath);
      if (!targetExports) continue;

      for (const spec of imp.specifiers) {
        if (spec.kind === "namespace") {
          namespaceImportFiles.set(spec.localName, resolvedPath);
        } else if (spec.kind === "default") {
          const targetSym = targetExports.get("default");
          if (targetSym) {
            importedSymbolBindings.set(spec.localName, targetSym);
          }
        } else {
          const targetSym = targetExports.get(spec.importedName);
          if (targetSym) {
            importedSymbolBindings.set(spec.localName, targetSym);
          }
        }
      }
    }

    // 3. CALLS edges.
    for (const call of fileMeta.calls ?? []) {
      const callerNode = call.callerQualifiedName
        ? callableByQualified.get(call.callerQualifiedName) ?? fileNode
        : fileNode;

      let targetNode: PersistedStructuralNode | null = null;

      if (call.receiverName === "this" && call.callerQualifiedName) {
        const dotIdx = call.callerQualifiedName.indexOf(".");
        if (dotIdx > 0) {
          const className = call.callerQualifiedName.slice(0, dotIdx);
          targetNode =
            callableByQualified.get(`${className}.${call.calleeName}`) ?? null;
        }
      } else if (call.receiverName) {
        const nsFilePath = namespaceImportFiles.get(call.receiverName);
        if (nsFilePath) {
          targetNode = exportedByFile.get(nsFilePath)?.get(call.calleeName) ?? null;
        }
      } else {
        targetNode =
          findUniqueCallableByName(fileSymbols, call.calleeName) ??
          importedSymbolBindings.get(call.calleeName) ??
          null;
      }

      if (
        targetNode &&
        (targetNode.node_type === "function" || targetNode.node_type === "method") &&
        targetNode.id !== callerNode.id
      ) {
        addEdge({
          repository_id: fileNode.repository_id,
          generation_id: fileNode.generation_id,
          source_node_id: callerNode.id,
          target_node_id: targetNode.id,
          relationship_type: "CALLS",
          source_file_path: filePath,
          start_line: call.startLine,
          end_line: call.endLine,
          metadata: {},
        });
      }
    }

    // 4. REFERENCES edges.
    for (const ref of fileMeta.references ?? []) {
      const sourceNode = ref.sourceQualifiedName
        ? callableByQualified.get(ref.sourceQualifiedName) ??
          classesByName.get(ref.sourceQualifiedName) ??
          fileNode
        : fileNode;

      const targetNode =
        findUniqueSymbolByName(fileSymbols, ref.targetName) ??
        importedSymbolBindings.get(ref.targetName) ??
        null;

      if (
        targetNode &&
        targetNode.id !== sourceNode.id &&
        (targetNode.node_type === "class" ||
          targetNode.node_type === "interface" ||
          targetNode.node_type === "type" ||
          targetNode.node_type === "enum")
      ) {
        addEdge({
          repository_id: fileNode.repository_id,
          generation_id: fileNode.generation_id,
          source_node_id: sourceNode.id,
          target_node_id: targetNode.id,
          relationship_type: "REFERENCES",
          source_file_path: filePath,
          start_line: ref.startLine,
          end_line: ref.endLine,
          metadata: { kind: ref.kind },
        });
      }
    }
  }

  return edges;
}

function findUniqueSymbolByName(
  symbols: readonly PersistedStructuralNode[],
  name: string
): PersistedStructuralNode | null {
  const matches = symbols.filter(
    (s) => s.name === name && s.node_type !== "method"
  );
  return matches.length === 1 ? matches[0] : null;
}

function findUniqueCallableByName(
  symbols: readonly PersistedStructuralNode[],
  name: string
): PersistedStructuralNode | null {
  const matches = symbols.filter(
    (s) => s.name === name && s.node_type === "function"
  );
  return matches.length === 1 ? matches[0] : null;
}
