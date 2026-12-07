import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

export async function buildStamp({ packDir, meta = {} }) {
  const hash = createHash("sha256");
  for (const name of ["manifest.json", "orbits.json"]) {
    hash.update(await readFile(path.join(packDir, name)));
  }
  hash.update(JSON.stringify(meta));
  return "too-polaroid-3d-sha256=" + hash.digest("hex").slice(0, 16);
}
