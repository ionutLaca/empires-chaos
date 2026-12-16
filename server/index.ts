// Serverul pentru producție: servește jocul construit (dist/) și camerele de multiplayer, pe același port.
// Folosire: npm run build && npm start      (portul se schimbă cu variabila PORT, implicit 8787)

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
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
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`ok, ${rooms.rooms.size} rooms`);
    return;
  }
  // Adresa jocului în rețeaua locală, pentru linkul de invitație când gazda a deschis jocul pe localhost.
  if (path === '/lan') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(lanAddresses().map((ip) => `http://${ip}:${PORT}`)));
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
/** Adresele acestui calculator în rețeaua locală (cele la care intră colegii). */
function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a!.address);
}

http.listen(PORT, () => {
  const lan = lanAddresses();
  console.log('\nEmpires Chaos is running.\n');
  console.log(`  On this computer:   http://localhost:${PORT}`);
  for (const ip of lan) console.log(`  For other players:  http://${ip}:${PORT}`);
  if (lan.length === 0) console.log('  (No network connection found: only this computer can play.)');
  console.log('\nOpen the game, choose Multiplayer and create a room, then send the code to the others.');
  console.log('Press Ctrl+C to stop the server.\n');
});
