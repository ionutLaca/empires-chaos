import { defineConfig, type Plugin } from 'vite';
import { RoomServer } from './server/rooms';

/**
 * Serverul de multiplayer rulează în același proces cu Vite, ca `npm run dev` (și `npm run preview`)
 * să aibă camerele gata, fără un al doilea terminal. În producție, același cod rulează în server/index.ts.
 */
function multiplayer(): Plugin {
  let rooms: RoomServer | null = null;
  const attach = (http: Parameters<RoomServer['attach']>[0] | null) => {
    if (!http) return;
    rooms ??= new RoomServer();
    rooms.attach(http);
    http.on('close', () => {
      rooms?.close();
      rooms = null;
    });
  };
  // Același /health ca în server/index.ts: browserul îl întreabă înainte să se conecteze.
  const health = (_req: unknown, res: { setHeader(k: string, v: string): void; end(s: string): void }) => {
    res.setHeader('content-type', 'text/plain');
    res.end(`ok, ${rooms?.rooms.size ?? 0} rooms`);
  };
  return {
    name: 'empires-multiplayer',
    configureServer: (server) => {
      server.middlewares.use('/health', health);
      attach(server.httpServer as Parameters<typeof attach>[0]);
    },
    configurePreviewServer: (server) => {
      server.middlewares.use('/health', health);
      attach(server.httpServer as Parameters<typeof attach>[0]);
    },
  };
}

// base './' face ca build-ul să meargă și pe GitHub Pages (https://<user>.github.io/empires-chaos/)
export default defineConfig({
  base: './',
  plugins: [multiplayer()],
  build: {
    chunkSizeWarningLimit: 2000,
  },
});
