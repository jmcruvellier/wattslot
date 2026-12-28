// Fichiers texte compressés une fois, à la construction : le serveur (InterfaceFiles, main.py)
// donne le « .gz » voisin au navigateur qui l'accepte, sans rien compresser lui-même.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { constants, gzipSync } from "node:zlib";

const dist = process.argv[2] ?? "dist";
let before = 0;
let after = 0;
for (const name of readdirSync(dist, { recursive: true })) {
  if (!/\.(js|css|svg|json|html)$/.test(name)) continue;
  const file = join(dist, name);
  const content = readFileSync(file);
  const packed = gzipSync(content, { level: constants.Z_BEST_COMPRESSION });
  if (content.length < 1024 || packed.length > content.length * 0.9) continue;
  writeFileSync(`${file}.gz`, packed);
  before += content.length;
  after += packed.length;
}
console.log(`Fichiers compressés : ${Math.round(before / 1024)} Ko → ${Math.round(after / 1024)} Ko`);
