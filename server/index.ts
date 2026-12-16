// Serverul pentru producție: servește jocul construit (dist/) și camerele de multiplayer, pe același port.
// Folosire: npm run build && npm start      (portul se schimbă cu variabila PORT, implicit 8787)
// Pe Render rulează exact așa (vezi render.yaml).

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { RoomServer } from './rooms';

const PORT = Number(process.env.PORT ?? 8787);
const DIST = resolve(import.meta.dirname, '../dist');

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

const rooms = new RoomServer();

const http = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
  if (path === '/health') {
    // Răspunsul poate fi citit și de pe alt domeniu (jocul de pe GitHub Pages îl folosește ca să trezească serverul).
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
    res.end(`ok, ${rooms.rooms.size} rooms`);
    return;
  }
  // Doar fișiere din dist/ (normalize + verificarea prefixului opresc căile de tipul ../../).
  let file = join(DIST, normalize(path));
  if (!file.startsWith(DIST)) {
    res.writeHead(403).end();
    return;
  }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
  if (!existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Game not built yet: run "npm run build" first. Multiplayer rooms are available on ws://<host>/mp.');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});

rooms.attach(http);
http.listen(PORT, () => console.log(`Empires Chaos: http://localhost:${PORT}  (multiplayer on ws://localhost:${PORT}/mp)`));
