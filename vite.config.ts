import { defineConfig, type Plugin } from 'vite';
import { contentSecurityPolicy } from './server/app';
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

/**
 * Build-ul pentru GitHub Pages (cu VITE_MP_SERVER): Pages nu poate trimite antete de securitate, așa că punem
 * politica de conținut (CSP) direct în pagină, cu voie de conectare la serverul de multiplayer de pe Render.
 * Fără VITE_MP_SERVER, jocul e servit de server/app.ts, care trimite politica drept antet.
 */
function pageSecurityPolicy(): Plugin {
  let mpServer = '';
  return {
    name: 'empires-csp',
    apply: 'build',
    configResolved: (config) => {
      mpServer = String(config.env.VITE_MP_SERVER ?? '');
    },
    transformIndexHtml: () => {
      if (!mpServer) return [];
      const url = new URL(mpServer);
      const ws = `${url.protocol}//${url.host}`;
      const http = ws.replace(/^ws/, 'http'); // /health, prin care pagina trezește serverul
      const csp = contentSecurityPolicy([ws, http], true);
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' }];
    },
  };
}

// base './' face ca build-ul să meargă și pe GitHub Pages (https://<user>.github.io/empires-chaos/)
export default defineConfig({
  base: './',
  plugins: [multiplayer(), pageSecurityPolicy()],
  build: {
    chunkSizeWarningLimit: 2000,
  },
});
