import path from "path";
import { Language } from "web-tree-sitter";

import type { SupportedLanguage } from "./language-detector";

const languagePromises = new Map<SupportedLanguage, Promise<Language>>();

export async function loadLanguage(
  language: SupportedLanguage
) {
  const existingLanguage = languagePromises.get(language);
  if (existingLanguage) {
    return existingLanguage;
  }

  let languagePath: string;

  switch (language) {
    case "typescript":
      languagePath = path.join(
        process.cwd(),
        "node_modules/tree-sitter-typescript/tree-sitter-typescript.wasm"
      );
      break;

    case "tsx":
      languagePath = path.join(
        process.cwd(),
        "node_modules/tree-sitter-typescript/tree-sitter-tsx.wasm"
      );
      break;

    case "javascript":
      languagePath = path.join(
        process.cwd(),
        "node_modules/tree-sitter-javascript/tree-sitter-javascript.wasm"
      );
      break;

    case "flow":
      throw new Error("Flow sources must be parsed with Hermes");

  }

  const languagePromise = Language.load(languagePath).catch((error: unknown) => {
    languagePromises.delete(language);
    throw error;
  });

  languagePromises.set(language, languagePromise);
  return languagePromise;
}
