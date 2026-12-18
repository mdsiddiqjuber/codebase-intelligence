import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const srcRoot = path.resolve("src");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const rel = specifier.slice(2);
      const target = path.join(srcRoot, rel + (rel.endsWith(".ts") ? "" : ".ts"));
      return { shortCircuit: true, url: pathToFileURL(target).href };
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.includes("/src/") &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".js") &&
      !specifier.endsWith(".mjs")
    ) {
      const parentPath = new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1");
      const target = path.resolve(path.dirname(parentPath), specifier + ".ts");
      return { shortCircuit: true, url: pathToFileURL(target).href };
    }
    return nextResolve(specifier, context);
  },
});

const { resolveModuleImportPath, resolveRepositoryGraphEdges } = await import(
  "../src/services/graph/graph-resolver.ts"
);
const { extractFileStructure } = await import(
  "../src/services/graph/structure-extractor.ts"
);
const { parseSourceFile } = await import(
  "../src/services/parser/tree-sitter.ts"
);

function toPersistedNodes(repositoryId, generationId, structures) {
  let seq = 0;
  const nodes = [];

  for (const structure of structures) {
    seq += 1;
    nodes.push({
      id: `node-${seq}`,
      repository_id: repositoryId,
      generation_id: generationId,
      node_type: "file",
      name: structure.filePath,
      qualified_name: structure.filePath,
      file_path: structure.filePath,
      start_line: 1,
      end_line: Math.max(1, structure.lineCount),
      metadata: {
        language: structure.language,
        imports: structure.imports,
        exports: structure.exports,
        calls: structure.calls,
        references: structure.references,
      },
    });

    for (const sym of structure.symbols) {
      seq += 1;
      nodes.push({
        id: `node-${seq}`,
        repository_id: repositoryId,
        generation_id: generationId,
        node_type: sym.nodeType,
        name: sym.name,
        qualified_name: sym.qualifiedName,
        file_path: structure.filePath,
        start_line: sym.startLine,
        end_line: sym.endLine,
        metadata: {
          exported: sym.exported,
          ...(sym.parentClassName
            ? { parentClassName: sym.parentClassName }
            : {}),
        },
      });
    }
  }

  return nodes;
}

async function parseFixture(filePath, sourceCode) {
  const tree = await parseSourceFile(sourceCode, filePath);
  try {
    return extractFileStructure(tree.rootNode, {
      filePath,
      language: filePath.endsWith(".tsx") ? "tsx" : "typescript",
      sourceCode,
    });
  } finally {
    tree.delete();
  }
}

test("extracts functions, classes, methods, interfaces, types, enums, imports, and calls from TypeScript", async () => {
  const source = `
import { formatEmail as normalizeEmail } from "./validate";
import React from "react";

export interface UserInput {
  email: string;
}

export type UserId = string;

export enum Role {
  Admin = "admin",
}

export class UserService {
  validate(input: UserInput): boolean {
    return this.checkEmail(input.email);
  }

  private checkEmail(email: string): boolean {
    return normalizeEmail(email).length > 0;
  }
}

export function createUser(input: UserInput): UserService {
  const service = new UserService();
  service.validate(input);
  return service;
}
`.trim();

  const structure = await parseFixture("src/users/service.ts", source);

  assert.deepEqual(
    structure.symbols.map((s) => `${s.nodeType}:${s.qualifiedName}:${s.exported}`),
    [
      "interface:UserInput:true",
      "type:UserId:true",
      "enum:Role:true",
      "class:UserService:true",
      "method:UserService.validate:false",
      "method:UserService.checkEmail:false",
      "function:createUser:true",
    ]
  );

  assert.equal(structure.imports.length, 2);
  assert.equal(structure.imports[0].specifier, "./validate");
  assert.deepEqual(structure.imports[0].specifiers, [
    { importedName: "formatEmail", localName: "normalizeEmail", kind: "named" },
  ]);

  assert.ok(
    structure.calls.some(
      (c) =>
        c.callerQualifiedName === "UserService.validate" &&
        c.receiverName === "this" &&
        c.calleeName === "checkEmail"
    )
  );
  assert.ok(
    structure.calls.some(
      (c) =>
        c.callerQualifiedName === "UserService.checkEmail" &&
        c.receiverName === null &&
        c.calleeName === "normalizeEmail"
    )
  );
  assert.ok(
    structure.references.some(
      (r) => r.kind === "new" && r.targetName === "UserService"
    )
  );
});

test("resolves relative imports, index files, TS ESM .js specifiers, and @/ aliases", () => {
  const known = new Set([
    "src/strings/validate.ts",
    "src/utils/index.ts",
    "src/components/Button.tsx",
    "src/lib/auth.ts",
  ]);

  assert.equal(
    resolveModuleImportPath("src/strings/use.ts", "./validate", known),
    "src/strings/validate.ts"
  );
  assert.equal(
    resolveModuleImportPath("src/strings/use.ts", "./validate.js", known),
    "src/strings/validate.ts"
  );
  assert.equal(
    resolveModuleImportPath("src/strings/use.ts", "../utils", known),
    "src/utils/index.ts"
  );
  assert.equal(
    resolveModuleImportPath("src/app/page.tsx", "@/components/Button", known),
    "src/components/Button.tsx"
  );
  assert.equal(
    resolveModuleImportPath("src/app/page.tsx", "react", known),
    null
  );
  assert.equal(
    resolveModuleImportPath("src/app/page.tsx", "./missing", known),
    null
  );
});

test("resolves containment, same-file calls, cross-file calls, and omits unresolved calls", async () => {
  const validateSource = `
export function formatEmail(raw: string): string {
  return helperTrim(raw);
}

function helperTrim(value: string): string {
  return value.trim().toLowerCase();
}
`.trim();

  const serviceSource = `
import { formatEmail as normalizeEmail } from "../strings/validate";
import { externalValidator } from "some-external-pkg";

export class AuthController {
  register(email: string): string {
    return this.prepare(email);
  }

  prepare(email: string): string {
    externalValidator(email);
    unknownLocalCall(email);
    return normalizeEmail(email);
  }
}
`.trim();

  const [validateStruct, serviceStruct] = await Promise.all([
    parseFixture("src/strings/validate.ts", validateSource),
    parseFixture("src/auth/controller.ts", serviceSource),
  ]);

  const nodes = toPersistedNodes("repo-1", "gen-1", [
    validateStruct,
    serviceStruct,
  ]);
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const edges = resolveRepositoryGraphEdges(nodes);

  // Class contains methods
  const containsMethodEdges = edges.filter((e) => {
    const src = nodeById.get(e.source_node_id);
    const tgt = nodeById.get(e.target_node_id);
    return (
      e.relationship_type === "CONTAINS" &&
      src?.node_type === "class" &&
      src.name === "AuthController" &&
      tgt?.node_type === "method"
    );
  });
  assert.deepEqual(
    containsMethodEdges.map((e) => nodeById.get(e.target_node_id)?.name),
    ["register", "prepare"]
  );

  // Relative import edge
  const importEdges = edges.filter((e) => e.relationship_type === "IMPORTS");
  assert.equal(importEdges.length, 1);
  assert.equal(
    nodeById.get(importEdges[0].source_node_id)?.file_path,
    "src/auth/controller.ts"
  );
  assert.equal(
    nodeById.get(importEdges[0].target_node_id)?.file_path,
    "src/strings/validate.ts"
  );

  // Same-file calls (formatEmail -> helperTrim, AuthController.register -> AuthController.prepare)
  const callPairs = edges
    .filter((e) => e.relationship_type === "CALLS")
    .map((e) => ({
      from: `${nodeById.get(e.source_node_id)?.file_path}#${nodeById.get(e.source_node_id)?.qualified_name}`,
      to: `${nodeById.get(e.target_node_id)?.file_path}#${nodeById.get(e.target_node_id)?.qualified_name}`,
    }));

  assert.ok(
    callPairs.some(
      (p) =>
        p.from === "src/strings/validate.ts#formatEmail" &&
        p.to === "src/strings/validate.ts#helperTrim"
    )
  );
  assert.ok(
    callPairs.some(
      (p) =>
        p.from === "src/auth/controller.ts#AuthController.register" &&
        p.to === "src/auth/controller.ts#AuthController.prepare"
    )
  );

  // Cross-file call via aliased import (AuthController.prepare -> formatEmail)
  assert.ok(
    callPairs.some(
      (p) =>
        p.from === "src/auth/controller.ts#AuthController.prepare" &&
        p.to === "src/strings/validate.ts#formatEmail"
    )
  );

  // Unresolved calls (externalValidator, unknownLocalCall) must NOT produce fabricated edges
  assert.equal(callPairs.length, 3);
});

test("repeated resolution produces no duplicate edges", async () => {
  const source = `
export function alpha(): number {
  return beta();
}
function beta(): number {
  return 1;
}
`.trim();

  const structure = await parseFixture("src/math.ts", source);
  const nodes = toPersistedNodes("repo-1", "gen-1", [structure]);
  const edges = resolveRepositoryGraphEdges(nodes);

  const uniqueKeys = new Set(
    edges.map(
      (e) =>
        `${e.source_node_id}|${e.target_node_id}|${e.relationship_type}|${e.source_file_path}|${e.start_line}|${e.end_line}`
    )
  );
  assert.equal(edges.length, uniqueKeys.size);
});

test("migration and graph services enforce repository isolation, generation safety, and RLS", async () => {
  const migration = await readFile(
    path.resolve("supabase/migrations/20261217000100_structural_graph.sql"),
    "utf8"
  );
  const graphStore = await readFile(
    path.resolve("src/services/graph/graph-store.ts"),
    "utf8"
  );
  const graphQueries = await readFile(
    path.resolve("src/services/graph/graph-queries.ts"),
    "utf8"
  );
  const ingestion = await readFile(
    path.resolve("src/services/ingestion/repository-ingestion.ts"),
    "utf8"
  );

  // RLS & service_role-only access
  assert.match(migration, /alter table public\.structural_nodes enable row level security/i);
  assert.match(migration, /alter table public\.structural_edges enable row level security/i);
  assert.match(migration, /revoke all on public\.structural_nodes, public\.structural_edges\s+from public, anon, authenticated/i);
  assert.match(migration, /grant all on public\.structural_nodes, public\.structural_edges\s+to service_role/i);

  // Idempotent upsert conflict keys
  assert.match(graphStore, /onConflict: NODE_CONFLICT_COLUMNS/);
  assert.match(graphStore, /onConflict: EDGE_CONFLICT_COLUMNS/);
  assert.match(graphStore, /Refusing to delete active structural graph generation/);

  // Queries always scope by active generation
  assert.match(graphQueries, /getActiveRepositoryGeneration\(repositoryId\)/);

  // Ingestion builds edges before generation activation and cleans up retired generations
  const edgeBuildIdx = ingestion.indexOf("buildAndPersistRepositoryGraphEdges(repository.id, generationId)");
  const activateIdx = ingestion.indexOf("activateIngestionGeneration(jobId, leaseToken)");
  assert.ok(edgeBuildIdx > 0 && activateIdx > edgeBuildIdx);
  assert.match(ingestion, /deleteRepositoryGraphGeneration\(/);
});
