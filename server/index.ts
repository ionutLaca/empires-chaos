// Serverul pentru producție: servește jocul construit (dist/) și camerele de multiplayer, pe același port.
// Folosire: npm run build && npm start      (portul se schimbă cu variabila PORT, implicit 8787)
// Pe Render rulează exact așa (vezi render.yaml). Codul serverului e în server/app.ts și server/rooms.ts.

import { createGameServer } from './app';

const PORT = Number(process.env.PORT ?? 8787);

const { http } = createGameServer();
http.listen(PORT, () => console.log(`Empires Chaos: http://localhost:${PORT}  (multiplayer on ws://localhost:${PORT}/mp)`));
