import { basename } from "node:path";

/**
 * The first file field of `meta` that is not a plain file name, as an error naming the JSON file and field, or null.
 * Content JSON stores file names relative to their folder; a plain name keeps `join(dir, field)` inside the folder
 * (and builds a safe feed URL), while `../x.mp4` would escape it.
 */
export function plainNameError(meta: object, jsonFile: string, fields: readonly string[]): string | null {
  for (const field of fields) {
    const value = (meta as Record<string, unknown>)[field];
    if (typeof value !== "string") continue;
    // basename strips path separators, so a value that survives it unchanged has no slashes; reject backslashes too.
    if (value !== basename(value) || value.includes("\\") || value === "." || value === "..") {
      return `${jsonFile}: ${field} ${JSON.stringify(value)} must be a plain file name, not a path`;
    }
  }
  return null;
}
