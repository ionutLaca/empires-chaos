import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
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
    rooms.attach(http, true); // pe același server ascultă și Vite (reîncărcarea paginii)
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

/**
 * Jocul ca aplicație instalabilă care merge și offline (PWA): un service worker păstrează în browser fișierele
 * jocului (o singură dată pe versiune), deci singleplayer-ul pornește fără internet, iar vizitele următoare nu mai
 * descarcă nimic de pe server. Panoul de debug (fișierele „debug-*”) nu intră: se descarcă doar dacă e cerut.
 * Înregistrarea e în src/pwa.ts.
 */
function offlineApp() {
  return VitePWA({
    registerType: 'autoUpdate',
    // Înregistrăm noi service worker-ul (src/pwa.ts), fără script pus direct în pagină (politica CSP îl refuză).
    injectRegister: false,
    manifest: {
      name: 'Empires Chaos',
      short_name: 'Empires Chaos',
      description: 'Four empires, three lanes each, one survivor. A 3D strategy game in your browser.',
      start_url: './',
      scope: './',
      display: 'fullscreen',
      display_override: ['fullscreen', 'standalone'],
      orientation: 'any',
      background_color: '#0e1116',
      theme_color: '#0e1116',
      icons: [
        { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    },
    workbox: {
      globPatterns: ['**/*.{js,css,html,svg,png,webp,webmanifest}'],
      globIgnores: ['**/debug-*.js'],
      // Fișierele comprimate de scripts/compress-dist.ts (.gz, .br) le alege serverul; nu le păstrăm de două ori.
      cleanupOutdatedCaches: true,
      clientsClaim: true,
      skipWaiting: true,
      // Adresele serverului (starea, multiplayer-ul) merg mereu la server, nu la pagina păstrată.
      navigateFallbackDenylist: [/^\/health/, /^\/mp/],
    },
  });
}

// base './' face ca build-ul să meargă și pe GitHub Pages (https://<user>.github.io/empires-chaos/)
export default defineConfig({
  base: './',
  plugins: [multiplayer(), pageSecurityPolicy(), offlineApp()],
  build: {
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: {
        // Panoul de debug primește un nume ușor de recunoscut, ca service worker-ul să-l lase deoparte.
        chunkFileNames: (chunk) => (chunk.name.toLowerCase().includes('debug') ? 'assets/debug-[hash].js' : 'assets/[name]-[hash].js'),
      },
    },
  },
});
