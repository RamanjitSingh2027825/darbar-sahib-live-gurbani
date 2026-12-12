/**
 * D-pad / remote-control navigation for Android TV (and keyboards).
 * Android WebView does not move focus between buttons on arrow keys, so a TV remote
 * could not operate the app. This moves focus to the nearest focusable element in the
 * pressed direction. It turns on at the first arrow key press, so touch phones are unaffected.
 */
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

type Dir = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

const visible = (el: HTMLElement) => {
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  const s = getComputedStyle(el);
  return s.visibility !== 'hidden' && s.display !== 'none';
};

/** Only navigate inside the top-most open overlay, if any. */
const scope = (): ParentNode => {
  const overlays = Array.from(document.querySelectorAll<HTMLElement>('div.fixed.inset-0'));
  return overlays.length ? overlays[overlays.length - 1] : document;
};

const move = (dir: Dir) => {
  const cur = document.activeElement as HTMLElement | null;
  const candidates = Array.from(scope().querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el !== cur && visible(el));
  if (!candidates.length) return;
  if (!cur || cur === document.body || !scope().contains(cur)) { candidates[0].focus(); return; }
  const a = cur.getBoundingClientRect();
  const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best: HTMLElement | null = null, bestScore = Infinity;
  for (const el of candidates) {
    const b = el.getBoundingClientRect();
    const bx = b.left + b.width / 2, by = b.top + b.height / 2;
    const dx = bx - ax, dy = by - ay;
    const forward = dir === 'ArrowRight' ? dx : dir === 'ArrowLeft' ? -dx : dir === 'ArrowDown' ? dy : -dy;
    const side = dir === 'ArrowRight' || dir === 'ArrowLeft' ? Math.abs(dy) : Math.abs(dx);
    if (forward <= 4) continue;
    const score = forward + side * 2;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) { best.focus(); best.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
};

/** Closes the top-most panel. Returns false when no panel is open. */
export const closeTopPanel = (): boolean => {
  const sc = scope();
  if (sc === document) return false;
  const close = sc.querySelector<HTMLElement>('[aria-label="Close"], [aria-label="Discard"]');
  if (!close) return false;
  close.click();
  return true;
};

export const installTvNavigation = () => {
  window.addEventListener('keydown', (e) => {
    const key = e.key as Dir;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) return;
    const t = e.target as HTMLElement;
    // Let text fields and sliders keep left/right for editing/seeking.
    if (t instanceof HTMLInputElement && (key === 'ArrowLeft' || key === 'ArrowRight') && ['text', 'range', 'search'].includes(t.type)) return;
    if (t instanceof HTMLTextAreaElement) return;
    document.body.classList.add('tv-mode');
    e.preventDefault();
    move(key);
  });
  // Remote "Back" button closes the open panel.
  window.addEventListener('keydown', (e) => {
    if ((e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') && closeTopPanel()) e.preventDefault();
  });
};
