import './lib/polyfills';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Strip temporary cache-busting query param after an in-app update reload
(function cleanUpdateQueryParam() {
  if (typeof window === 'undefined' || window.location.protocol === 'file:') return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('_upd')) {
      url.searchParams.delete('_upd');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  } catch {
    // ignore
  }
})();

// Clean up any stale dev-mode Service Worker so Vite dev assets are never intercepted
if (import.meta.env.DEV && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((regs) => {
      regs.forEach((reg) => {
        if (reg.active?.scriptURL.includes('dev-sw.js') || reg.installing?.scriptURL.includes('dev-sw.js')) {
          reg.unregister().catch(() => {});
        }
      });
    })
    .catch(() => {});
}

// Lock browser pull-to-refresh & overscroll reload on installed mobile PWA (Android Chrome / iOS Safari)
(function installNativePullToRefreshLock() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  let startX = 0;
  let startY = 0;
  let scrollParent: HTMLElement | null = null;

  const findVerticalScrollParent = (el: HTMLElement | null): HTMLElement | null => {
    let cur = el;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const style = window.getComputedStyle(cur);
      const oy = style.overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && cur.scrollHeight > cur.clientHeight + 1) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  };

  document.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      const target = e.target instanceof HTMLElement ? e.target : null;
      scrollParent = findVerticalScrollParent(target);
    },
    {passive: true}
  );

  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length !== 1 || !e.cancelable) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (
        target &&
        (target.closest('canvas') ||
          target.closest('input[type="range"]') ||
          target.closest('.touch-none'))
      ) {
        return;
      }

      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      // Only block downward pull when already scrolled to the very top
      if (dy > 0 && Math.abs(dy) >= Math.abs(dx)) {
        const docScrollTop =
          window.scrollY ||
          document.documentElement.scrollTop ||
          document.body.scrollTop ||
          0;
        const containerScrollTop = scrollParent ? scrollParent.scrollTop : 0;
        if (docScrollTop <= 0 && containerScrollTop <= 0) {
          e.preventDefault();
        }
      }
    },
    {passive: false}
  );

  // Prevent iOS Safari pinch-zoom on the app chrome
  document.addEventListener(
    'gesturestart',
    (e) => {
      if (e.cancelable) e.preventDefault();
    },
    {passive: false}
  );
})();

createRoot(document.getElementById('root')!).render(<App />);

