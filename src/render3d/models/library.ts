import daci from '../../../art/daci.pack?url';
import egipteni from '../../../art/egipteni.pack?url';
import harta from '../../../art/harta.pack?url';
import romani from '../../../art/romani.pack?url';
import vikingi from '../../../art/vikingi.pack?url';
import { UNIT_KINDS, type CivId } from '../../game/civs';
import { readBuildings, type BuildingModels } from './buildings';
import { readPack, type Pack } from './pack';
import { readSoldier, type SoldierModel } from './soldiers';

/** „harta” are terenul și copacii; restul sunt imperiile. Atlanții (doar pentru teste) nu au modele. */
export type PackName = Exclude<CivId, 'atlanti'> | 'harta';

const URLS: Record<PackName, string> = { romani, daci, egipteni, vikingi, harta };
const packs = new Map<PackName, Promise<Pack>>();

/** Cum stă descărcarea modelelor: de aici spune fereastra Settings de ce se văd încă formele simple. */
export type ModelsStatus = 'ready' | 'loading' | 'missing';
const statuses = new Map<PackName, ModelsStatus>();
let listener: (() => void) | null = null;

export function modelsStatus(): ModelsStatus {
  const all = [...statuses.values()];
  return all.includes('loading') ? 'loading' : all.includes('missing') ? 'missing' : 'ready';
}

/** Apelat când se schimbă ceva în modelsStatus() (ca ecranul Settings să se actualizeze). */
export function onModelsChange(fn: () => void): void {
  listener = fn;
}

function setStatus(name: PackName, status: ModelsStatus): void {
  statuses.set(name, status);
  listener?.();
}

/** Unde ține browserul pachetele descărcate: nu se mai cer la vizita următoare și merg și fără internet. */
const CACHE = 'models';

/**
 * Ia un pachet din browser sau, dacă nu e acolo (ori copia nu se poate citi), îl descarcă. Numele fișierului se schimbă
 * odată cu modelele, deci copia nu se învechește.
 */
async function download(url: string): Promise<Pack> {
  // Un browser vechi nu poate desface pachetele: nu le mai cere degeaba la fiecare vizită.
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unpack the models.');
  // Cache Storage lipsește pe adresele fără https și poate fi oprit de browser; atunci pachetul doar se descarcă.
  const cache = import.meta.env.DEV ? null : await openCache();
  const kept = await cache?.match(url).catch(() => undefined);
  const pack = await (kept && readPack(kept).catch(() => null));
  if (pack) return pack;
  const res = await fetch(url);
  const copy = res.clone();
  const fresh = await readPack(res);
  // Se păstrează abia după ce s-a putut citi.
  cache?.put(url, copy).catch(() => {});
  return fresh;
}

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE);
  } catch {
    return null;
  }
}

/** Șterge pachetele versiunilor vechi ale jocului. */
async function forgetOldPacks(): Promise<void> {
  const cache = await openCache();
  const current = new Set(Object.values(URLS).map((url) => new URL(url, location.href).href));
  for (const { url } of (await cache?.keys()) ?? []) if (!current.has(url)) await cache?.delete(url);
}

/** Pachetul cerut; se descarcă o singură dată, apoi e același la toate meciurile. */
export function loadPack(name: PackName): Promise<Pack> {
  let pack = packs.get(name);
  if (!pack) {
    pack = download(URLS[name]);
    packs.set(name, pack);
    setStatus(name, 'loading');
    pack.then(
      () => setStatus(name, 'ready'),
      () => {
        // Fără internet (sau dacă serverul nu răspunde), meciul următor încearcă din nou.
        packs.delete(name);
        setStatus(name, 'missing');
      },
    );
  }
  return pack;
}

/** Începe descărcarea tuturor modelelor, ca primul meci să le aibă deja. */
export function preloadModels(): void {
  for (const name of Object.keys(URLS) as PackName[]) loadPack(name).catch(() => {});
  forgetOldPacks().catch(() => {});
}

/**
 * Descarcă un pachet, îl citește cu `read` și dă modelele lui `use`. Dacă nu se poate (fără internet, browser vechi),
 * rămân formele simple, desenate din cod.
 */
export function withModels<T>(name: CivId | 'harta', read: (pack: Pack) => Promise<T>, use: (models: T) => void): void {
  if (name === 'atlanti') return;
  loadPack(name)
    .then(read)
    .then((models) => {
      use(models);
      // Dacă la un meci dinainte nu s-au putut citi, acum s-a putut.
      setStatus(name, 'ready');
    })
    .catch((e: unknown) => {
      setStatus(name, 'missing');
      console.warn(`3D models for ${name} are not available, using the simple shapes.`, e);
    });
}

/** Modelele unui imperiu: clădirile și unitățile lui. */
export interface CivModels {
  buildings: BuildingModels;
  soldiers: SoldierModel[];
}

export async function readCiv(pack: Pack): Promise<CivModels> {
  // Al doilea erou nu are model propriu în pachet: se desenează cu modelul altei unități (vezi LOOK_SCALE din army.ts).
  const kinds = UNIT_KINDS.filter((kind) => pack.head.soldiers[kind]);
  const [buildings, soldiers] = await Promise.all([readBuildings(pack), Promise.all(kinds.map((kind) => readSoldier(pack, kind)))]);
  return { buildings, soldiers };
}
