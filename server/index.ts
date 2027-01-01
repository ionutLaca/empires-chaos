// Serverul pentru producție: jocul construit (dist/) și camerele de multiplayer, pe același port.
// Folosire: npm run build && npm start      (portul se schimbă cu variabila PORT, implicit 8787)
// Pe Render rulează la fel (vezi render.yaml), dar jocul se deschide de pe GitHub Pages.
// Codul serverului e în server/app.ts și server/rooms.ts.

import { PAGES_URL, createGameServer } from './app';

const PORT = Number(process.env.PORT ?? 8787);

// Render pune singur variabila RENDER; acolo, jocul se deschide de pe GitHub Pages, ca să nu consume traficul planului gratuit.
const { http } = createGameServer({ site: process.env.RENDER ? PAGES_URL : undefined });
http.listen(PORT, () => console.log(`Empires Chaos: http://localhost:${PORT}  (multiplayer on ws://localhost:${PORT}/mp)`));
