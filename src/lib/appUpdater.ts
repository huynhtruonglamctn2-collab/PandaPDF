declare const __APP_BUILD_ID__: string | undefined;
declare const __APP_BUILD_TIME__: string | undefined;

export interface BuildInfo {
  buildId: string;
  buildTime: string;
  formattedTime: string;
}

export interface UpdateCheckResult {
  status: 'update-available' | 'up-to-date' | 'offline' | 'standalone-file' | 'error';
  remoteBuildTime?: string;
  remoteFormattedTime?: string;
  hasWaitingWorker?: boolean;
  message: string;
}

function formatViDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Mới nhất';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} · ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function getCurrentBuildInfo(): BuildInfo {
  const buildId =
    typeof __APP_BUILD_ID__ === 'string' && __APP_BUILD_ID__
      ? __APP_BUILD_ID__
      : 'local';
  const buildTime =
    typeof __APP_BUILD_TIME__ === 'string' && __APP_BUILD_TIME__
      ? __APP_BUILD_TIME__
      : new Date().toISOString();

  return {
    buildId,
    buildTime,
    formattedTime: formatViDateTime(buildTime),
  };
}

export function isStandaloneFileMode(): boolean {
  return typeof window !== 'undefined' && window.location.protocol === 'file:';
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), ms);
    promise
      .then((res) => {
        window.clearTimeout(timer);
        resolve(res);
      })
      .catch(() => {
        window.clearTimeout(timer);
        resolve(null);
      });
  });
}

export async function checkForAppUpdate(): Promise<UpdateCheckResult> {
  if (isStandaloneFileMode()) {
    return {
      status: 'standalone-file',
      message:
        'Bạn đang mở bản tệp HTML ngoại tuyến. Để dùng bản mới nhất, hãy mở link web online hoặc xuất lại file HTML mới.',
    };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      status: 'offline',
      message: 'Thiết bị đang ngoại tuyến. Vui lòng bật Wi-Fi hoặc 4G/5G để kiểm tra cập nhật.',
    };
  }

  const current = getCurrentBuildInfo();
  let hasWaitingWorker = false;

  // 1. Proactively nudge any registered Service Worker to check for a newer script.
  // Only count a worker as a pending update when an ACTIVE worker is already controlling
  // AND a genuinely newer WAITING worker is queued (never treat fresh first-time `installing`
  // right after an update reload as another pending update!).
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    const regs = await withTimeout(navigator.serviceWorker.getRegistrations(), 2500);
    if (regs && regs.length > 0) {
      await Promise.all(
        regs.map(async (reg) => {
          await withTimeout(reg.update(), 2500);
          if (reg.active && reg.waiting) {
            hasWaitingWorker = true;
          }
        })
      );
    }
  }

  // 2. Fetch live version.json bypassing every HTTP & Service Worker cache
  try {
    const base = import.meta.env.BASE_URL || '/';
    const url = `${window.location.origin}${base}version.json?_t=${Date.now()}`;
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Pragma: 'no-cache',
      },
    });

    if (res.ok) {
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const data = (await res.json()) as { buildId?: string; buildTime?: string };
        const remoteId = typeof data.buildId === 'string' ? data.buildId : '';
        const remoteTime = typeof data.buildTime === 'string' ? data.buildTime : '';

        const curNum = Number(current.buildId);
        const remNum = Number(remoteId);
        const hasValidNumericIds =
          Number.isFinite(curNum) && curNum > 0 && Number.isFinite(remNum) && remNum > 0;

        // Remote is strictly newer than current build (prevents CDN-lagged older version.json
        // or identical buildId from causing an infinite update loop!)
        const remoteIsNewer = hasValidNumericIds
          ? remNum > curNum + 1000
          : Boolean(remoteId && remoteId !== current.buildId);
        const remoteMatchesCurrent = hasValidNumericIds
          ? remNum <= curNum + 1000
          : Boolean(remoteId && remoteId === current.buildId);

        if (remoteIsNewer || (!remoteMatchesCurrent && hasWaitingWorker)) {
          const remoteFmt = remoteTime ? formatViDateTime(remoteTime) : undefined;
          return {
            status: 'update-available',
            remoteBuildTime: remoteTime,
            remoteFormattedTime: remoteFmt,
            hasWaitingWorker,
            message: remoteFmt
              ? `Đã có phiên bản mới (${remoteFmt}). Bấm "Cập nhật ngay" để tải bản mới nhất!`
              : 'Đã có phiên bản mới trên máy chủ. Bấm "Cập nhật ngay" để tải bản mới nhất!',
          };
        }

        return {
          status: 'up-to-date',
          remoteBuildTime: remoteTime,
          remoteFormattedTime: remoteTime ? formatViDateTime(remoteTime) : current.formattedTime,
          hasWaitingWorker: false,
          message: `Bạn đang dùng phiên bản mới nhất (${current.formattedTime}). Không cần cập nhật thêm.`,
        };
      }
    }
  } catch {
    // Fall through to waiting-worker or graceful error handling below
  }

  if (hasWaitingWorker) {
    return {
      status: 'update-available',
      hasWaitingWorker: true,
      message: 'Đã phát hiện bản cập nhật mới đang chờ áp dụng. Bấm "Cập nhật ngay" để tải lại!',
    };
  }

  return {
    status: 'error',
    message:
      'Không thể đọc thông tin phiên bản từ máy chủ, nhưng bạn vẫn có thể bấm "Làm mới đệm" để tải lại sạch ứng dụng.',
  };
}

/**
 * Forces a clean app update on mobile PWA / browser without deleting user data.
 * Preserves IndexedDB (saved PDFs, scan drafts, notebooks, custom fonts) & localStorage (settings, signatures).
 */
export async function applyAppUpdate(
  onProgress?: (percent: number, label: string) => void
): Promise<void> {
  if (isStandaloneFileMode()) {
    throw new Error('Không thể tự động cập nhật trong chế độ mở file HTML ngoại tuyến.');
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Thiết bị đang ngoại tuyến. Hãy kết nối mạng rồi thử cập nhật lại.');
  }

  onProgress?.(15, 'Đang kiểm tra máy chủ');

  // 1. Unregister stale Service Workers so iOS Safari / Android Chrome won't serve old precached HTML/JS
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    onProgress?.(38, 'Đang làm mới trình chạy nền');
    const regs = await withTimeout(navigator.serviceWorker.getRegistrations(), 3000);
    if (regs && regs.length > 0) {
      await Promise.all(
        regs.map(async (reg) => {
          try {
            reg.waiting?.postMessage({ type: 'SKIP_WAITING' });
          } catch {
            // ignore
          }
          await withTimeout(reg.unregister(), 2000);
        })
      );
    }
  }

  // 2. Purge stale app/Workbox Cache Storage (keep cached Google Fonts for speed, never touch IndexedDB/localStorage)
  onProgress?.(68, 'Đang xóa bộ nhớ đệm bản cũ');
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cacheNames = await window.caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => !name.includes('google-fonts') && !name.includes('gstatic-fonts'))
          .map((name) => window.caches.delete(name))
      );
    } catch {
      // Ignore cache API restrictions
    }
  }

  // 3. Ping app base HTML (respects GitHub Pages /PandaPDF/ subpath!) with no-store
  onProgress?.(88, 'Đang tải phiên bản mới nhất');
  try {
    const base = import.meta.env.BASE_URL || '/';
    await withTimeout(
      fetch(`${window.location.origin}${base}?_upd=${Date.now()}`, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' },
      }),
      3000
    );
  } catch {
    // Proceed to reload regardless
  }

  onProgress?.(100, 'Đang khởi động lại bản mới');
  await new Promise((resolve) => window.setTimeout(resolve, 420));

  // 4. Hard cache-busting reload (cleans up ?_upd on next boot inside main.tsx)
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set('_upd', String(Date.now()));
  window.location.replace(nextUrl.toString());
}
