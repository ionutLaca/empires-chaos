// Serverul HTTP al jocului: servește jocul construit (dist/), răspunde la /health și primește camerele de multiplayer.
// E separat de server/index.ts (care doar îl pornește) ca testele să-l poată porni pe un port oarecare.

import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { brotliCompressSync, constants as zlib, gzipSync } from 'node:zlib';
import { RoomServer } from './rooms';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Tipurile de fișiere care merită comprimate (imaginile și fonturile sunt deja comprimate). */
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg']);

/**
 * Fișierele comprimate, ținute în memorie (dist/ nu se schimbă cât rulează serverul; cheia include și data
 * modificării, pentru `npm run build` cu serverul pornit). Render numără traficul pe planul gratuit:
 * jocul (~690 KB de JavaScript) ajunge la ~150 KB comprimat.
 */
const compressed = new Map<string, Buffer>();
function compressedFile(file: string, mtimeMs: number, encoding: 'br' | 'gzip'): Buffer {
  const key = `${encoding}:${mtimeMs}:${file}`;
  let body = compressed.get(key);
  if (!body) {
    const raw = readFileSync(file);
    body =
      encoding === 'br'
        ? brotliCompressSync(raw, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: raw.length } })
        : gzipSync(raw, { level: 9 });
    compressed.set(key, body);
  }
  return body;
}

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

export function securityHeaders(req: IncomingMessage): Record<string, string> {
  const host = req.headers.host ?? '';
  // 'self' acoperă și ws/wss pe același server în browserele noi; pentru cele mai vechi îl scriem explicit.
  const csp = contentSecurityPolicy(HOST_RE.test(host) ? [`ws://${host}`, `wss://${host}`] : []);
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

export interface GameServer {
  http: Server;
  rooms: RoomServer;
}

/** Creează serverul (fără să-l pornească): `http.listen(port)` îl pornește. */
export function createGameServer(options: { dist?: string; rooms?: RoomServer } = {}): GameServer {
  const dist = resolve(options.dist ?? join(import.meta.dirname, '../dist'));
  const rooms = options.rooms ?? new RoomServer();

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const headers = securityHeaders(req);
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
      return reply(200, `ok, ${rooms.rooms.size} rooms`, { 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
    }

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
    const accepts = String(req.headers['accept-encoding'] ?? '');
    const encoding = !COMPRESSIBLE.has(ext) ? null : /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : null;
    if (encoding) {
      const body = compressedFile(file, stat.mtimeMs, encoding);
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
