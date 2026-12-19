import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellAlertIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useAuth } from '../context/AuthContext';
import API from '../api/axios';
import {
  fetchVapidConfig,
  getNotificationPermission,
  isIOSNonStandalone,
  isPushSupported,
  registerServiceWorker,
  syncPushSubscription,
} from '../utils/pushNotifications';

const formatRelativeTime = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const diffSeconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSeconds < 45) return 'Just now';
  const minutes = Math.floor(diffSeconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const kindAccent = (kind) => {
  const k = String(kind || '').toLowerCase();
  if (k.includes('notice')) return 'text-amber-300';
  if (k.includes('security')) return 'text-emerald-300';
  if (k.includes('recheck')) return 'text-purple-300';
  if (k.includes('test')) return 'text-sky-300';
  return 'text-orange-300';
};

// Shows WhatsApp-style in-app banners for new notifications and silently
// registers this device for Web Push (permission is requested on the first
// user interaction, with no extra bell/button cluttering the portal).
const NotificationBanners = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const userId = user?._id ? String(user._id) : '';
  const notificationsEnabled = user?.notificationsEnabled !== false;

  const [banners, setBanners] = useState([]);

  const knownIdsRef = useRef(new Set());
  const hasLoadedRef = useRef(false);
  const activeUserIdRef = useRef('');
  const bannerSeqRef = useRef(0);
  const bannerTimersRef = useRef(new Map());
  const recentBannerKeysRef = useRef(new Map());

  const dismissBanner = useCallback((key) => {
    const timer = bannerTimersRef.current.get(key);
    if (timer) {
      window.clearTimeout(timer);
      bannerTimersRef.current.delete(key);
    }
    setBanners((prev) => prev.filter((banner) => banner.key !== key));
  }, []);

  const enqueueBanner = useCallback((item = {}) => {
    if (!item.title && !item.body) return;
    const id = item._id || item.notificationId || '';
    const dedupeKey = id ? `id:${id}` : `txt:${item.title || ''}|${item.body || ''}`;
    const now = Date.now();
    const last = recentBannerKeysRef.current.get(dedupeKey);
    if (last && now - last < 15000) return;
    recentBannerKeysRef.current.set(dedupeKey, now);
    for (const [key, timestamp] of recentBannerKeysRef.current) {
      if (now - timestamp > 60000) recentBannerKeysRef.current.delete(key);
    }

    const key = `banner-${++bannerSeqRef.current}`;
    setBanners((prev) => [...prev.slice(-2), { ...item, key }]);
    const timer = window.setTimeout(() => {
      bannerTimersRef.current.delete(key);
      setBanners((prev) => prev.filter((banner) => banner.key !== key));
    }, 7000);
    bannerTimersRef.current.set(key, timer);
  }, []);

  useEffect(
    () => () => {
      for (const timer of bannerTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      bannerTimersRef.current.clear();
    },
    []
  );

  const refreshNotifications = useCallback(
    async ({ baseline = false, showBanners = true } = {}) => {
      const requestUserId = activeUserIdRef.current;
      if (!requestUserId) return;
      try {
        const res = await API.get('/notifications', { params: { limit: 30 } });
        if (activeUserIdRef.current !== requestUserId) return;
        const data = res.data?.data || {};
        const list = Array.isArray(data.notifications) ? data.notifications : [];
        const isBaseline = baseline || !hasLoadedRef.current;
        hasLoadedRef.current = true;

        const newItems = [];
        for (const item of list) {
          const id = String(item?._id || item?.id || '');
          if (!id) continue;
          if (!knownIdsRef.current.has(id)) {
            knownIdsRef.current.add(id);
            if (!isBaseline && showBanners && !item.readAt) {
              newItems.push(item);
            }
          }
        }

        if (newItems.length > 0) {
          [...newItems].reverse().forEach((item) => enqueueBanner(item));
        }
      } catch (err) {
        if (err?.response?.status === 401) return;
        // Keep polling quiet — push messages and the next poll will retry.
      }
    },
    [enqueueBanner]
  );

  const markReadById = useCallback(async (id) => {
    if (!id) return;
    try {
      await API.post(`/notifications/${id}/read`);
    } catch {
      // Best effort only.
    }
  }, []);

  // Poll the inbox (fallback for banners when push permission is unavailable).
  useEffect(() => {
    activeUserIdRef.current = userId;
    knownIdsRef.current = new Set();
    hasLoadedRef.current = false;
    recentBannerKeysRef.current = new Map();
    for (const timer of bannerTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    bannerTimersRef.current.clear();
    setBanners([]);

    if (!userId || !notificationsEnabled) return undefined;

    refreshNotifications({ baseline: true, showBanners: false });

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshNotifications();
    }, 20000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshNotifications();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [userId, notificationsEnabled, refreshNotifications]);

  // Silently repair the push subscription when notifications are enabled in
  // settings and the browser has already granted permission. Permission itself
  // is only requested from the dashboard prompt or the settings toggle.
  useEffect(() => {
    if (!userId || !notificationsEnabled) return undefined;
    let cancelled = false;

    const syncPush = async () => {
      if (!isPushSupported() || isIOSNonStandalone()) return;
      if (!window.isSecureContext) return;
      if (getNotificationPermission() !== 'granted') return;

      const registration = await registerServiceWorker();
      if (cancelled || !registration) return;

      let config = { enabled: false, publicKey: null };
      try {
        config = await fetchVapidConfig();
      } catch {
        return;
      }
      if (cancelled || !config.enabled || !config.publicKey) return;

      await syncPushSubscription({ repair: true, publicKey: config.publicKey });
    };

    syncPush();

    return () => {
      cancelled = true;
    };
  }, [userId, notificationsEnabled]);

  // React to push messages delivered while the portal is open and to browser
  // subscription changes forwarded by the service worker.
  useEffect(() => {
    if (!userId || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return undefined;
    }

    const handleMessage = (event) => {
      const message = event.data;
      if (!message || typeof message !== 'object') return;
      if (!notificationsEnabled) return;

      if (message.type === 'PUSH_NOTIFICATION') {
        const payload = message.notification || {};
        const id = payload.notificationId ? String(payload.notificationId) : '';
        if (id) {
          if (knownIdsRef.current.has(id)) {
            refreshNotifications({ showBanners: false });
            return;
          }
          knownIdsRef.current.add(id);
        }
        enqueueBanner({
          _id: id || undefined,
          notificationId: id || undefined,
          title: payload.title || 'The Classroom',
          body: payload.body || '',
          url: payload.url || '/',
          kind: payload.kind || 'general',
          createdAt: payload.createdAt || new Date().toISOString(),
        });
        refreshNotifications({ showBanners: false });
      } else if (message.type === 'NOTIFICATION_CLICK') {
        if (message.notificationId) markReadById(String(message.notificationId));
        refreshNotifications({ showBanners: false });
      } else if (message.type === 'PUSH_SUBSCRIPTION_CHANGE') {
        syncPushSubscription({ repair: true }).catch(() => {});
      }
    };

    navigator.serviceWorker.addEventListener('message', handleMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleMessage);
    };
  }, [userId, notificationsEnabled, enqueueBanner, refreshNotifications, markReadById]);

  if (!user) return null;

  const openTarget = (target) => {
    const url = target || '/';
    if (/^https?:\/\//i.test(url)) {
      window.location.assign(url);
      return;
    }
    const path = url.startsWith('/') ? url : `/${url}`;
    if (path !== `${window.location.pathname}${window.location.search}`) {
      navigate(path);
    }
  };

  const handleBannerClick = (banner) => {
    dismissBanner(banner.key);
    const id = String(banner._id || banner.notificationId || '');
    if (id) markReadById(id);
    openTarget(banner.url || '/');
  };

  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-0 z-[90] flex flex-col items-center gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))]"
      aria-live="polite"
    >
      {banners.map((banner) => (
        <div
          key={banner.key}
          className="lm-notif-banner pointer-events-auto flex w-full max-w-md items-start gap-3 px-3.5 py-3 shadow-chrome"
        >
          <span
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] ${kindAccent(banner.kind)}`}
          >
            <BellAlertIcon className="h-5 w-5" />
          </span>
          <button
            type="button"
            onClick={() => handleBannerClick(banner)}
            className="min-w-0 flex-1 text-left"
          >
            <p className="truncate text-sm font-bold leading-snug text-slate-100">
              {banner.title || 'The Classroom'}
            </p>
            {banner.body && (
              <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-slate-300">
                {banner.body}
              </p>
            )}
            <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-orange-300/80">
              {formatRelativeTime(banner.createdAt) || 'Tap to open'}
            </p>
          </button>
          <button
            type="button"
            onClick={() => dismissBanner(banner.key)}
            aria-label="Dismiss notification"
            className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-100"
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
};

export default NotificationBanners;
