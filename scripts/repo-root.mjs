// The repository root as a filesystem path, from any script's import.meta.url. fileURLToPath decodes %20
// (spaces in the path) and maps file:///C:/... to C:\... on Windows; the trailing separator is dropped.
import { fileURLToPath } from "node:url";

export function repoRoot(importMetaUrl) {
  return fileURLToPath(new URL("..", importMetaUrl)).replace(/[\\/]$/, "");
}
