// Material 3 touch ripple for the 'material' theme. One delegated pointerdown
// listener draws a wave inside the pressed control; material.css styles it.
// The wave sits in its own clipping surface, so the control keeps its layout
// and overflow; a static control is made position: relative only while a
// ripple is showing.

const RIPPLE_TARGETS = [
  'button',
  '[data-btn]',
  '[data-icon-btn]',
  '[data-card-action]',
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  'header[data-nav-container] a[href]:not([href="/"])',
].join(',');

// Toggles, select triggers and disabled controls get no ripple
const RIPPLE_EXCLUDED = [
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="radio"]',
  '[aria-autocomplete]',
  ':disabled',
  '[aria-disabled="true"]',
  '[data-disabled]',
].join(',');

const SURFACE_CLASS = 'md-ripple-surface';
const WAVE_CLASS = 'md-ripple';
// The md-ripple animation in material.css runs 550ms; this is the fallback
// for when animationend never fires
const WAVE_LIFETIME_MS = 700;

// A static control is only made relative when that moves nothing: no
// absolutely positioned descendant may be laid out against an outer ancestor
const MAX_SCANNED_DESCENDANTS = 300;

const positionedHosts = new WeakSet<HTMLElement>();

const canPositionHost = (host: HTMLElement) => {
  const descendants = host.getElementsByTagName('*');
  if (descendants.length > MAX_SCANNED_DESCENDANTS) return false;
  for (const node of Array.from(descendants)) {
    if (!(node instanceof HTMLElement)) continue;
    if (getComputedStyle(node).position !== 'absolute') continue;
    const anchor = node.offsetParent;
    if (anchor && !host.contains(anchor)) return false;
  }
  return true;
};

const findSurface = (host: HTMLElement): HTMLElement | null => {
  for (const child of Array.from(host.children)) {
    if (child.classList.contains(SURFACE_CLASS)) {
      return child as HTMLElement;
    }
  }
  return null;
};

const releaseHost = (host: HTMLElement, surface: HTMLElement) => {
  if (surface.childElementCount > 0) return;
  surface.remove();
  // React may have replaced the host's children, so a newer surface can still be running
  if (findSurface(host)) return;
  if (positionedHosts.has(host)) {
    positionedHosts.delete(host);
    if (host.style.position === 'relative') {
      host.style.removeProperty('position');
    }
  }
};

const spawnRipple = (host: HTMLElement, event: PointerEvent) => {
  const rect = host.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;

  if (!positionedHosts.has(host) && getComputedStyle(host).position === 'static') {
    if (!canPositionHost(host)) return;
    host.style.position = 'relative';
    positionedHosts.add(host);
  }

  let surface = findSurface(host);
  if (!surface) {
    surface = document.createElement('span');
    surface.className = SURFACE_CLASS;
    surface.setAttribute('aria-hidden', 'true');
    host.appendChild(surface);
  }

  // The surface fills the padding box, so measure from inside the border
  const width = host.clientWidth || rect.width;
  const height = host.clientHeight || rect.height;
  const x = event.clientX - rect.left - host.clientLeft;
  const y = event.clientY - rect.top - host.clientTop;
  const radius = Math.hypot(Math.max(x, width - x), Math.max(y, height - y));

  const wave = document.createElement('span');
  wave.className = WAVE_CLASS;
  wave.style.setProperty('--m3-ripple-x', `${x}px`);
  wave.style.setProperty('--m3-ripple-y', `${y}px`);
  wave.style.setProperty('--m3-ripple-size', `${radius * 2}px`);
  surface.appendChild(wave);

  const ownerSurface = surface;
  let timer = 0;
  const finish = () => {
    if (timer === -1) return;
    window.clearTimeout(timer);
    timer = -1;
    wave.remove();
    releaseHost(host, ownerSurface);
  };
  timer = window.setTimeout(finish, WAVE_LIFETIME_MS);
  wave.addEventListener('animationend', finish, { once: true });
};

export function installMaterialRipple(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  const reducedMotion =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

  const handlePointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    if (document.body.dataset.theme !== 'material') return;
    if (reducedMotion?.matches) return;

    const target = event.target;
    if (!(target instanceof Element)) return;

    const host = target.closest<HTMLElement>(RIPPLE_TARGETS);
    if (!host || host.matches(RIPPLE_EXCLUDED)) return;

    spawnRipple(host, event);
  };

  document.addEventListener('pointerdown', handlePointerDown, { capture: true, passive: true });

  return () => {
    document.removeEventListener('pointerdown', handlePointerDown, { capture: true });
  };
}
