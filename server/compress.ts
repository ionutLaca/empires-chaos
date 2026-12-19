// Fișierele jocului, comprimate. Jocul construit are ~690 KB de JavaScript; comprimat ajunge la ~150 KB,
// iar Render numără traficul pe planul gratuit.
//
// Comprimarea cea mai bună (brotli, calitatea 11) durează peste o secundă de procesor pentru tot jocul. Făcută de
// server la prima cerere, oprea pentru atâta timp tot serverul, deci și meciurile care rulau (pe planul gratuit
// Render, cu 0,15 dintr-un procesor, chiar câteva secunde). De aceea `npm run build` comprimă dinainte
// (scripts/compress-dist.ts scrie lângă fiecare fișier un .br și un .gz), iar serverul doar le citește.

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { brotliCompress, brotliCompressSync, constants as zlib, gzip, gzipSync } from 'node:zlib';

/** Tipurile de fișiere care merită comprimate (imaginile și fonturile sunt deja comprimate). */
export const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg']);
/** Fișierele mai mici de atât pleacă așa cum sunt (comprimarea nu câștigă aproape nimic). */
export const MIN_COMPRESS_SIZE = 1024;

export type Encoding = 'br' | 'gzip';
const SUFFIX: Record<Encoding, string> = { br: '.br', gzip: '.gz' };

/** Comprimă dinainte toate fișierele potrivite din `dir` (și subdosare). Întoarce câte a comprimat. */
export function precompress(dir: string): number {
  let count = 0;
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    const stat = statSync(file);
    if (stat.isDirectory()) {
      count += precompress(file);
      continue;
    }
    if (!COMPRESSIBLE.has(extname(file)) || stat.size < MIN_COMPRESS_SIZE) continue;
    const raw = readFileSync(file);
    writeFileSync(file + SUFFIX.br, brotliCompressSync(raw, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: raw.length } }));
    writeFileSync(file + SUFFIX.gzip, gzipSync(raw, { level: 9 }));
    count++;
  }
  return count;
}

/** Fișierele comprimate, ținute în memorie; `null` = se comprimă chiar acum, în fundal. */
const cache = new Map<string, Buffer | null>();

/**
 * Varianta comprimată a unui fișier, sau `null` dacă încă nu e gata (atunci fișierul pleacă necomprimat).
 * Întâi caută fișierul comprimat la build (.br/.gz, mai nou decât originalul). Dacă lipsește (un build vechi),
 * îl comprimă în fundal, pe alt fir, cu o calitate mai mică: serverul nu se oprește nicio clipă.
 * Cheia include data modificării, pentru `npm run build` cu serverul pornit.
 */
export function compressedFile(file: string, mtimeMs: number, encoding: Encoding): Buffer | null {
  const key = `${encoding}:${mtimeMs}:${file}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  try {
    const pre = file + SUFFIX[encoding];
    if (statSync(pre).mtimeMs >= mtimeMs) {
      const body = readFileSync(pre);
      cache.set(key, body);
      return body;
    }
  } catch {
    // nu există: îl facem mai jos
  }
  cache.set(key, null);
  const done = (err: Error | null, body: Buffer) => (err ? cache.delete(key) : cache.set(key, body));
  const raw = readFileSync(file);
  if (encoding === 'br') brotliCompress(raw, { params: { [zlib.BROTLI_PARAM_QUALITY]: 6 } }, done);
  else gzip(raw, { level: 6 }, done);
  return null;
}
