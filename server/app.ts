// Serverul HTTP al jocului: servește jocul construit (dist/; pe Render trimite spre GitHub Pages), răspunde la /health și
// primește camerele de multiplayer.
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

/** Jocul publicat pe GitHub Pages, din același commit ca serverul de pe Render. */
export const PAGES_URL = 'https://ionutlaca.github.io/empires-chaos/';

/**
 * Service worker-ul primit de cine a mai deschis jocul la adresa de pe Render: browserul lui păstrează jocul vechi și
 * l-ar deschide mereu pe acela, fără să mai întrebe serverul. Acesta șterge ce s-a păstrat și se dă la o parte, apoi
 * pagina se reîncarcă singură (src/pwa.ts, niciodată în timpul unui meci) și ajunge pe GitHub Pages.
 * Nu poate fi redirecționat ca restul: browserele refuză un service worker venit printr-o redirecționare.
 */
const FAREWELL_SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).then(() => self.registration.unregister()),
));
`;

/** Ce se păstrează dintr-o adresă redirecționată: o cale obișnuită și codul camerei, ca răspunsul să nu poată fi umflat. */
const PAGE_PATH_RE = /^[\w./-]{1,100}$/;
const ROOM_RE = /^[\w-]{1,64}$/;

/** Aceeași cale și aceeași cameră (`?room=...`), dar pe `site`; o cale ciudată duce la prima pagină de acolo. */
function pageOn(site: string, path: string, query: string): string {
  const url = new URL(site);
  const file = normalize(path).replace(/^\/+/, '');
  if (PAGE_PATH_RE.test(file)) url.pathname += file;
  const room = new URLSearchParams(query).get('room') ?? '';
  if (ROOM_RE.test(room)) url.searchParams.set('room', room);
  return url.href;
}

export interface GameServer {
  http: Server;
  rooms: RoomServer;
}

/**
 * Creează serverul (fără să-l pornească): `http.listen(port)` îl pornește.
 * `site`: adresa la care e publicat jocul, dacă nu aici. Pe Render e GitHub Pages: planul gratuit are 5 GB de trafic pe
 * lună, pe care oricine i-ar putea consuma descărcând fișierele jocului. De aici pleacă atunci doar camerele și /health.
 */
export function createGameServer(options: { dist?: string; rooms?: RoomServer; site?: string } = {}): GameServer {
  const dist = resolve(options.dist ?? join(import.meta.dirname, '../dist'));
  const rooms = options.rooms ?? new RoomServer();
  const { site } = options;

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const headers = securityHeaders(req);
    const reply = (status: number, text: string, extra: Record<string, string> = {}) => {
      res.writeHead(status, { ...headers, 'content-type': 'text/plain; charset=utf-8', ...extra });
      res.end(req.method === 'HEAD' ? undefined : text);
    };

    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(405, 'Method not allowed', { allow: 'GET, HEAD' });

    // Un link cu „%” stricat (de ex. /%E0%A4%A) arunca o eroare care oprea tot serverul.
    const [rawPath, ...query] = (req.url ?? '/').split('?');
    let path: string;
    try {
      path = decodeURIComponent(rawPath);
    } catch {
      return reply(400, 'Bad request');
    }
    if (path.includes('\0')) return reply(400, 'Bad request');

    if (path === '/health') {
      // Răspunsul poate fi citit și de pe alt domeniu (jocul de pe GitHub Pages îl folosește ca să trezească serverul).
      return reply(200, `ok, ${rooms.status()}`, { 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
    }

    if (site) {
      if (path === '/sw.js') return reply(200, FAREWELL_SW, { 'content-type': MIME['.js'], 'cache-control': 'no-cache' });
      // Browserul ține minte o zi, ca un link vechi să nu aștepte de fiecare dată trezirea serverului.
      return reply(302, '', { location: pageOn(site, path, query.join('?')), 'cache-control': 'public, max-age=86400' });
    }

    // Doar fișiere din dist/. Prefixul se verifică împreună cu separatorul: altfel și un dosar vecin
    // cu numele „dist-ceva” ar trece de verificare (prin căi de tipul /../dist-ceva/fișier).
    const asked = join(dist, normalize(path));
    if (!asked.startsWith(dist + sep)) return reply(403, 'Forbidden');
    const file = existsSync(asked) && !statSync(asked).isDirectory() ? asked : join(dist, 'index.html');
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
