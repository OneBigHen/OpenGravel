/** A geologic map unit in words a rider would use. */

const AGES: readonly (readonly [olderThanMillion: number, words: string])[] = [
  [539, "older than any animal with a shell"],
  [485, "when trilobites were new"],
  [443, "when almost all life was still in the sea"],
  [419, "when plants were first moving onto land"],
  [359, "when fish ruled the seas and the first forests grew"],
  [299, "when coal swamps covered the lowlands"],
  [252, "before the first dinosaurs"],
  [201, "when the first dinosaurs appeared"],
  [143, "in the time of the long-necked giant dinosaurs"],
  [66, "in the last age of the dinosaurs"],
  [2.6, "after the dinosaurs, in the age of mammals"],
  [0, "from the ice ages or since"],
];

export function rockAge(millions: number): string {
  const round = millions >= 100 ? Math.round(millions / 5) * 5 : millions >= 10 ? Math.round(millions) : Math.round(millions * 10) / 10;
  const count = millions >= 1_000 ? `${(millions / 1_000).toFixed(1)} billion` : millions >= 1 ? `${round} million` : `${Math.max(1, Math.round(millions * 1_000)).toLocaleString("en-US")} thousand`;
  return `About ${count} years old, ${AGES.find(([older]) => millions >= older)?.[1] ?? ""}`;
}

/** "Major:{shale,sandstone}, Minor:{limestone}" or "mudstone, sandstone, shale, minor conglomerate": the first two kinds. */
export function rockKinds(written: string): string | null {
  const main = /major:\s*\{([^}]*)\}/i.exec(written)?.[1] ?? written.replace(/\w+:\s*\{[^}]*\}/g, "");
  const kinds = [...new Set(main.split(/[,;]/).map((kind) => kind.trim().toLowerCase().replace(/^(volcanic|plutonic|metamorphic|sedimentary|igneous|intrusive|extrusive)$/, "$1 rock")).filter((kind) => kind !== "" && kind.length <= 30 && !kind.startsWith("minor")))].slice(0, 2);
  if (kinds.length === 0) return null;
  const words = kinds.join(" and ");
  return words[0]!.toUpperCase() + words.slice(1);
}
