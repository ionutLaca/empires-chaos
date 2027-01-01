// Serverul HTTP al jocului: servește jocul construit (dist/), răspunde la /health și primește camerele de multiplayer.
// E separat de server/index.ts (care doar îl pornește) ca testele să-l poată porni pe un port oarecare.

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { COMPRESSIBLE, MIN_COMPRESS_SIZE, compressedFile, pickEncoding } from './compress';
import { RoomServer } from './rooms';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  // Descrierea aplicației instalabile (PWA): numele, iconițele, culorile.
  '.webmanifest': 'application/manifest+json',
};

/** Un nume de server normal (litere, cifre, puncte, cratime, port); altceva nu punem într-un antet. */
const HOST_RE = /^[a-z0-9.-]+(:\d{1,5})?$/i;

/**
 * Antetele de securitate pentru fiecare răspuns (recomandările OWASP pentru antete HTTP):
 * - Content-Security-Policy: pagina poate încărca scripturi, stiluri, imagini și conexiuni doar de pe acest server.
 *   Dacă vreodată un nume de jucător ar strecura cod în pagină, browserul refuză să-l ruleze.
 *   ('unsafe-inline' la stiluri: interfața folosește atribute style="--civ:…" pentru culorile civilizațiilor.)
 * - frame-ancestors / X-Frame-Options: jocul nu poate fi pus într-un iframe pe alt site (clickjacking).
 * - nosniff: browserul nu „ghicește” tipul fișierelor.
 * - Strict-Transport-Security: după prima vizită pe https, browserul nu mai încearcă http.
 */
/**
 * Politica de conținut (CSP). `connect` = adresele în plus la care pagina are voie să se conecteze.
 * `inPage`: pentru eticheta <meta> din pagină (GitHub Pages nu poate trimite antete), unde frame-ancestors nu merge.
 */
export function contentSecurityPolicy(connect: string[], inPage = false): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    ["connect-src 'self'", ...connect].join(' '),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(inPage ? [] : ["frame-ancestors 'none'"]),
  ].join('; ');
}

/** `connect` = adresele în plus la care pagina are voie să se conecteze (de unde vin modelele 3D). */
export function securityHeaders(req: IncomingMessage, connect: string[] = []): Record<string, string> {
  const host = req.headers.host ?? '';
  // 'self' acoperă și ws/wss pe același server în browserele noi; pentru cele mai vechi îl scriem explicit.
  const csp = contentSecurityPolicy([...(HOST_RE.test(host) ? [`ws://${host}`, `wss://${host}`] : []), ...connect]);
  return {
    'content-security-policy': csp,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'cross-origin-opener-policy': 'same-origin',
    'strict-transport-security': 'max-age=31536000',
  };
}

/** Jocul publicat pe GitHub Pages, din același commit: fișierele din assets/ au acolo exact aceleași nume. */
export const PAGES_URL = 'https://ionutlaca.github.io/empires-chaos/';

/** Un pachet cu modele 3D din build (assets/romani-D2Cva5il.pack). */
const PACK_RE = /^\/assets\/[\w-]+\.pack$/;

export interface GameServer {
  http: Server;
  rooms: RoomServer;
}

/**
 * Creează serverul (fără să-l pornească): `http.listen(port)` îl pornește.
 * `modelsFrom`: adresa de unde se descarcă modelele 3D (3 MB), dacă nu de aici. Pe Render e GitHub Pages: planul gratuit
 * are 5 GB de trafic pe lună, iar Pages dă voie oricărui site să-i citească fișierele. Dacă modelul nu e încă acolo
 * (Pages publică cu un minut mai târziu), jocul rămâne la formele simple până la meciul următor.
 */
export function createGameServer(options: { dist?: string; rooms?: RoomServer; modelsFrom?: string } = {}): GameServer {
  const dist = resolve(options.dist ?? join(import.meta.dirname, '../dist'));
  const rooms = options.rooms ?? new RoomServer();
  const { modelsFrom } = options;
  const connect = modelsFrom ? [new URL(modelsFrom).origin] : [];

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const headers = securityHeaders(req, connect);
    const reply = (status: number, text: string, extra: Record<string, string> = {}) => {
      res.writeHead(status, { ...headers, 'content-type': 'text/plain; charset=utf-8', ...extra });
      res.end(req.method === 'HEAD' ? undefined : text);
    };

    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(405, 'Method not allowed', { allow: 'GET, HEAD' });

    // Un link cu „%” stricat (de ex. /%E0%A4%A) arunca o eroare care oprea tot serverul.
    let path: string;
    try {
      path = decodeURIComponent((req.url ?? '/').split('?')[0]);
    } catch {
      return reply(400, 'Bad request');
    }
    if (path.includes('\0')) return reply(400, 'Bad request');

    if (path === '/health') {
      // Răspunsul poate fi citit și de pe alt domeniu (jocul de pe GitHub Pages îl folosește ca să trezească serverul).
      return reply(200, `ok, ${rooms.status()}`, { 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
    }

    if (modelsFrom && PACK_RE.test(path)) return reply(302, '', { location: new URL(path.slice(1), modelsFrom).href });

    // Doar fișiere din dist/. Prefixul se verifică împreună cu separatorul: altfel și un dosar vecin
    // cu numele „dist-ceva” ar trece de verificare (prin căi de tipul /../dist-ceva/fișier).
    let file = join(dist, normalize(path));
    if (file !== dist && !file.startsWith(dist + sep)) return reply(403, 'Forbidden');
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
    if (!existsSync(file)) {
      return reply(404, 'Game not built yet: run "npm run build" first. Multiplayer rooms are available on ws://<host>/mp.');
    }
    const stat = statSync(file);
    const ext = extname(file);
    // Fișierele din assets/ au în nume o amprentă a conținutului (index-D2Cva5il.js): un build nou le dă alt nume,
    // deci browserul le poate păstra un an fără să mai întrebe. index.html se verifică la fiecare vizită (ETag),
    // dar se descarcă din nou doar dacă s-a schimbat.
    const hashed = file.startsWith(join(dist, 'assets') + sep);
    const etag = `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
    const cache: Record<string, string> = hashed
      ? { 'cache-control': 'public, max-age=31536000, immutable' }
      : { 'cache-control': 'no-cache', etag };
    if (!hashed && req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ...headers, ...cache });
      return res.end();
    }
    const type = { 'content-type': MIME[ext] ?? 'application/octet-stream', vary: 'accept-encoding', ...cache };
    const compressible = COMPRESSIBLE.has(ext) && stat.size >= MIN_COMPRESS_SIZE;
    const encoding = compressible ? pickEncoding(String(req.headers['accept-encoding'] ?? '')) : null;
    // null: varianta comprimată se pregătește în fundal (build vechi, fără .br/.gz); de data asta pleacă necomprimat.
    const body = encoding ? compressedFile(file, stat.mtimeMs, encoding) : null;
    if (encoding && body) {
      res.writeHead(200, { ...headers, ...type, 'content-encoding': encoding, 'content-length': String(body.length) });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
    res.writeHead(200, { ...headers, ...type, 'content-length': String(stat.size) });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  };

  const http = createServer((req, res) => {
    try {
      handle(req, res);
    } catch (err) {
      // Ultima plasă de siguranță: o cerere ciudată primește o eroare, serverul merge mai departe.
      console.error('Request failed:', req.url, err);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end();
    }
  });
  rooms.attach(http);
  return { http, rooms };
}
