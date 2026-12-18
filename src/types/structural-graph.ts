export type StructuralNodeType =
  | "file"
  | "function"
  | "class"
  | "method"
  | "interface"
  | "type"
  | "enum";

export type StructuralRelationshipType =
  | "IMPORTS"
  | "CONTAINS"
  | "CALLS"
  | "REFERENCES";

export interface ExtractedImportSpecifier {
  importedName: string;
  localName: string;
  kind: "named" | "default" | "namespace";
}

export interface ExtractedImport {
  specifier: string;
  specifiers: ExtractedImportSpecifier[];
  startLine: number;
  endLine: number;
}

export interface ExtractedExport {
  exportedName: string;
  localName: string;
  isDefault: boolean;
}

export interface ExtractedCall {
  calleeName: string;
  receiverName: string | null;
  callerQualifiedName: string | null;
  startLine: number;
  endLine: number;
}

export interface ExtractedReference {
  targetName: string;
  sourceQualifiedName: string | null;
  kind: "type" | "extends" | "implements" | "new";
  startLine: number;
  endLine: number;
}

export interface ExtractedSymbol {
  nodeType: Exclude<StructuralNodeType, "file">;
  name: string;
  qualifiedName: string;
  parentClassName: string | null;
  exported: boolean;
  startLine: number;
  endLine: number;
}

export interface ExtractedFileStructure {
  filePath: string;
  language: string;
  lineCount: number;
  symbols: ExtractedSymbol[];
  imports: ExtractedImport[];
  exports: ExtractedExport[];
  calls: ExtractedCall[];
  references: ExtractedReference[];
}

export interface PersistedStructuralNode {
  id: string;
  repository_id: string;
  generation_id: string;
  node_type: StructuralNodeType;
  name: string;
  qualified_name: string | null;
  file_path: string;
  start_line: number;
  end_line: number;
  metadata: Record<string, unknown>;
}

export interface ResolvedStructuralEdgeInput {
  repository_id: string;
  generation_id: string;
  source_node_id: string;
  target_node_id: string;
  relationship_type: StructuralRelationshipType;
  source_file_path: string;
  start_line: number;
  end_line: number;
  metadata: Record<string, unknown>;
}

export interface StructuralNodeSummary {
  id: string;
  nodeType: StructuralNodeType;
  name: string;
  qualifiedName: string | null;
  filePath: string;
  startLine: number;
  endLine: number;
  metadata: Record<string, unknown>;
}

export interface StructuralEdgeSummary {
  id: string;
  relationshipType: StructuralRelationshipType;
  sourceNodeId: string;
  targetNodeId: string;
  sourceFilePath: string;
  startLine: number;
  endLine: number;
  metadata: Record<string, unknown>;
}
