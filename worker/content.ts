import { AGUS } from "./content.gen";

export const DEFAULT_SLUG = "stand-in";

/** The curated docs of the agu named by AGU_SLUG (default: the stand-in). Unknown slugs throw. */
export function curatedFor(
  env: { AGU_SLUG?: string },
  agus: Record<string, { id: string; text: string }[]> = AGUS,
): { id: string; text: string }[] {
  const slug = env.AGU_SLUG || DEFAULT_SLUG;
  const docs = agus[slug];
  if (!docs) throw new Error(`unknown agu ${JSON.stringify(slug)}; known: ${Object.keys(agus).join(", ")}`);
  return docs;
}
