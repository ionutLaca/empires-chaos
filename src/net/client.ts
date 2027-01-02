import { CLOSE_ROOM_ERROR, MP_PATH, MP_VERSION, readServerMsg, type ClientMsg, type ServerMsg } from './protocol';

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

/**
 * Pe planul gratuit, Render oprește serverul după 15 minute fără jucători și îl repornește la prima cerere
 * (durează cam un minut). Întrebăm /health până răspunde serverul nostru, ca să nu deschidem WebSocket-ul
 * cât timp Render încă pornește serverul. Întoarce false dacă serverul nu răspunde nici după ~90 de secunde.
 */
export async function wakeServer(onWaiting: () => void): Promise<boolean> {
  const url = serverUrl().replace(/^ws/, 'http').replace(/\/mp$/, '/health');
  const deadline = Date.now() + 90_000;
  let first = true;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      if (res.ok && (await res.text()).startsWith('ok')) return true;
    } catch {
      // serverul încă pornește
    }
    if (first) onWaiting();
    first = false;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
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

  private opening = false;

  constructor(
    private readonly onMessage: (msg: ServerMsg) => void,
    /** `canRejoin`: false dacă serverul a închis camera (nu are rost să mai intri în ea). */
    private readonly onClose: (reason: string, canRejoin: boolean) => void,
    /** Apelat dacă serverul doarme și trebuie așteptat (Render, plan gratuit). */
    private readonly onWaking: () => void = () => {},
  ) {}

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** Am cerut ceva serverului și încă se face conexiunea. */
  get connecting(): boolean {
    return this.queue.length > 0;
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

  private async open(): Promise<void> {
    if (this.ws || this.opening) return;
    this.opening = true;
    const awake = await wakeServer(this.onWaking);
    this.opening = false;
    if (this.queue.length === 0) return; // între timp jucătorul a renunțat
    if (!awake) {
      this.queue = [];
      this.onClose("Can't reach the multiplayer server.", true);
      return;
    }
    let opened = false;
    const ws = new WebSocket(serverUrl() + MP_VERSION);
    this.ws = ws;
    ws.binaryType = 'arraybuffer'; // stările meciului vin în binar (vezi packSnapshot)
    ws.onopen = () => {
      opened = true;
      for (const m of this.queue) ws.send(JSON.stringify(m));
      this.queue = [];
    };
    ws.onmessage = (e) => {
      try {
        this.onMessage(readServerMsg(e.data as string | ArrayBuffer));
      } catch (err) {
        console.error('Bad multiplayer message', err);
      }
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return; // am închis-o noi
      this.ws = null;
      this.queue = [];
      this.onClose(opened ? e.reason || 'Connection to the server was lost.' : "Can't reach the multiplayer server.", e.code !== CLOSE_ROOM_ERROR);
    };
  }
}
