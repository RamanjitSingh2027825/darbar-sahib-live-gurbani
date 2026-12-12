export interface FavoriteItem {
  id: string;
  title: string;
  type: 'live' | 'local' | 'remote';
  /** For "remote": the original https://sgpc.net/... MP3 URL. */
  url: string;
  date: number;
  /** Set when an old like could not be repaired (see migrateFavorites). */
  broken?: boolean;
}

const KEY = 'darbar_favorites';
const MIGRATED_KEY = 'darbar_favorites_migrated_v2';

export const isRemoteHttpUrl = (url: string) => /^https?:\/\//i.test(url) && !/localhost|_capacitor_/i.test(url);

export const loadFavorites = (): FavoriteItem[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '[]') as FavoriteItem[];
  } catch {
    return [];
  }
};

export const saveFavorites = (favs: FavoriteItem[]) => {
  localStorage.setItem(KEY, JSON.stringify(favs));
  window.dispatchEvent(new CustomEvent('favorites-changed', { detail: favs }));
};

export const isFavorite = (id: string) => loadFavorites().some((f) => f.id === id);

export const toggleFavorite = (item: Omit<FavoriteItem, 'date'>): boolean => {
  const favs = loadFavorites();
  if (favs.some((f) => f.id === item.id)) {
    saveFavorites(favs.filter((f) => f.id !== item.id));
    return false;
  }
  saveFavorites([...favs, { ...item, date: Date.now() }]);
  return true;
};

export const removeFavorite = (id: string) => saveFavorites(loadFavorites().filter((f) => f.id !== id));

/**
 * Older versions saved liked archive tracks with the URL of a temporary cached copy
 * (http://localhost/_capacitor_file_/.../cache/cache_<name>). Android clears that cache
 * after a few days, after which the like failed with "Buffering failed. Recording
 * disabled." This repairs those entries by finding the original SGPC URL by title in
 * the archive catalogue, and marks the ones it cannot find.
 */
export const migrateFavorites = async (lookupUrlByTitle: (title: string) => Promise<string | null>) => {
  if (localStorage.getItem(MIGRATED_KEY)) return;
  const favs = loadFavorites();
  let changed = false;
  for (const f of favs) {
    if (f.type !== 'remote' || isRemoteHttpUrl(f.url)) continue;
    const url = await lookupUrlByTitle(f.title).catch(() => null);
    changed = true;
    if (url) {
      f.url = url;
      f.id = url;
      f.broken = false;
    } else {
      f.broken = true;
    }
  }
  // De-duplicate after re-keying.
  const seen = new Set<string>();
  const deduped = favs.filter((f) => (seen.has(f.id) ? false : (seen.add(f.id), true)));
  if (changed || deduped.length !== favs.length) saveFavorites(deduped);
  localStorage.setItem(MIGRATED_KEY, '1');
};
