import { MP_PATH, type ClientMsg, type ServerMsg } from './protocol';

/**
 * Adresa serverului de multiplayer. Implicit e același server de pe care s-a încărcat pagina
 * (`npm run dev` sau `npm start`). Pentru un build găzduit separat (de ex. GitHub Pages),
 * adresa se dă la build: VITE_MP_SERVER=wss://serverul-meu.example.com/mp npm run build
 */
export function serverUrl(): string {
  const fromEnv = import.meta.env.VITE_MP_SERVER as string | undefined;
  if (fromEnv) return fromEnv;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${MP_PATH}`;
}

/** Un identificator al acestui browser, ca serverul să ne dea înapoi locul dacă ne reconectăm. */
export function playerToken(): string {
  let t = localStorage.getItem('ec-token');
  if (!t) {
    // crypto.randomUUID există doar pe https și localhost; colegii din rețea intră pe http://<ip>, unde lipsește.
    t = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('ec-token', t);
  }
  return t;
}

/** Conexiunea WebSocket cu serverul de camere. */
export class MpClient {
  private ws: WebSocket | null = null;
  private queue: ClientMsg[] = [];

  constructor(
    private readonly onMessage: (msg: ServerMsg) => void,
    private readonly onClose: (reason: string) => void,
  ) {}

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  send(msg: ClientMsg): void {
    if (this.connected) this.ws!.send(JSON.stringify(msg));
    else {
      this.queue.push(msg);
      this.open();
    }
  }

  close(): void {
    const ws = this.ws;
    this.ws = null;
    this.queue = [];
    ws?.close();
  }

  private open(): void {
    if (this.ws) return;
    let opened = false;
    const ws = new WebSocket(serverUrl());
    this.ws = ws;
    ws.onopen = () => {
      opened = true;
      for (const m of this.queue) ws.send(JSON.stringify(m));
      this.queue = [];
    };
    ws.onmessage = (e) => {
      try {
        this.onMessage(JSON.parse(e.data as string) as ServerMsg);
      } catch (err) {
        console.error('Bad multiplayer message', err);
      }
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return; // am închis-o noi
      this.ws = null;
      this.queue = [];
      this.onClose(opened ? e.reason || 'Connection to the server was lost.' : "Can't reach the multiplayer server.");
    };
  }
}
