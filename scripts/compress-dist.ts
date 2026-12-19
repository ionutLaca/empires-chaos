// Pasul de la final al lui `npm run build`: comprimă dinainte jocul construit (dist/), ca serverul să nu mai
// comprime nimic cât rulează meciuri (vezi server/compress.ts).
import { join } from 'node:path';
import { precompress } from '../server/compress';

const dist = join(import.meta.dirname, '../dist');
const started = performance.now();
const count = precompress(dist);
console.log(`Compressed ${count} files in dist/ (brotli + gzip) in ${Math.round(performance.now() - started)} ms`);
