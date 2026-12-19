import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowPathIcon,
  BellAlertIcon,
  PaperAirplaneIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { useAuth } from '../context/AuthContext';
import API from '../api/axios';
import {
  fetchPushStatus,
  fetchVapidConfig,
  getCurrentPushSubscription,
  getNotificationPermission,
  getPushSupportHint,
  isIOSNonStandalone,
  isPushSupported,
  registerServiceWorker,
  sendTestPush,
  subscribeToPush,
  syncPushSubscription,
  unsubscribeFromPush,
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
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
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

const NotificationCenter = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const userId = user?._id ? String(user._id) : '';

  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [panelOpen, setPanelOpen] = useState(false);
  const [banners, setBanners] = useState([]);
  const [markingAll, setMarkingAll] = useState(false);

  const [supported, setSupported] = useState(() => isPushSupported());
  const [permission, setPermission] = useState(() => getNotificationPermission());
  const [serverConfig, setServerConfig] = useState({
    checked: false,
    enabled: false,
    publicKey: null,
    error: '',
  });
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [serverSubscriptions, setServerSubscriptions] = useState(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState('');
  const [pushError, setPushError] = useState('');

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
        const res = await API.get('/notifications', { params: { limit: 40 } });
        if (activeUserIdRef.current !== requestUserId) return;
        const data = res.data?.data || {};
        const list = Array.isArray(data.notifications) ? data.notifications : [];
        const unread = Number(data.unreadCount);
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

        setNotifications(list);
        setUnreadCount(Number.isFinite(unread) ? unread : 0);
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
      const res = await API.post(`/notifications/${id}/read`);
      const data = res.data?.data || {};
      const readAt = data.notification?.readAt || new Date().toISOString();
      setNotifications((prev) =>
        prev.map((item) =>
          String(item._id || item.id) === String(id) ? { ...item, readAt } : item
        )
      );
      if (typeof data.unreadCount === 'number') {
        setUnreadCount(data.unreadCount);
      } else {
        setUnreadCount((count) => Math.max(0, count - 1));
      }
    } catch {
      // The next poll resyncs the read state.
    }
  }, []);

  // Mirror the unread count onto the installed PWA icon badge where supported.
  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    try {
      if (userId && unreadCount > 0 && typeof navigator.setAppBadge === 'function') {
        navigator.setAppBadge(unreadCount).catch(() => {});
      } else if (typeof navigator.clearAppBadge === 'function') {
        navigator.clearAppBadge().catch(() => {});
      }
    } catch {
      // App badge API is optional.
    }
  }, [userId, unreadCount]);

  // Load and poll the in-app notification inbox for the signed-in user.
  useEffect(() => {
    activeUserIdRef.current = userId;
    knownIdsRef.current = new Set();
    hasLoadedRef.current = false;
    recentBannerKeysRef.current = new Map();
    for (const timer of bannerTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    bannerTimersRef.current.clear();
    setNotifications([]);
    setUnreadCount(0);
    setBanners([]);
    setPanelOpen(false);

    if (!userId) return undefined;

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
  }, [userId, refreshNotifications]);

  const refreshPushState = useCallback(async () => {
    const supportedNow = isPushSupported();
    setSupported(supportedNow);
    setPermission(getNotificationPermission());
    if (!supportedNow) {
      setPushSubscribed(false);
      return;
    }

    try {
      const config = await fetchVapidConfig();
      setServerConfig({
        checked: true,
        enabled: Boolean(config.enabled && config.publicKey),
        publicKey: config.publicKey || null,
        error: '',
      });
    } catch (err) {
      setServerConfig({
        checked: true,
        enabled: false,
        publicKey: null,
        error: err?.response?.data?.message || err?.message || 'Could not reach the notification server.',
      });
    }

    const current = await getCurrentPushSubscription();
    setPushSubscribed(Boolean(current));

    try {
      const status = await fetchPushStatus();
      setServerSubscriptions(
        typeof status.subscriptions === 'number' ? status.subscriptions : 0
      );
    } catch {
      // Status is optional diagnostics.
    }
  }, []);

  // Register the service worker, read server push config, and auto-repair a
  // missing subscription whenever notification permission is already granted.
  useEffect(() => {
    if (!userId) return undefined;
    let cancelled = false;

    const init = async () => {
      const supportedNow = isPushSupported();
      if (!cancelled) setSupported(supportedNow);
      if (!cancelled) setPermission(getNotificationPermission());
      if (!supportedNow) return;

      const registration = await registerServiceWorker();
      if (cancelled) return;
      if (!registration) {
        setPushError(
          'Service worker registration failed. Make sure the site is opened over HTTPS and reload.'
        );
        return;
      }

      let config = { publicKey: null, enabled: false };
      try {
        config = await fetchVapidConfig();
        if (cancelled) return;
        setServerConfig({
          checked: true,
          enabled: Boolean(config.enabled && config.publicKey),
          publicKey: config.publicKey || null,
          error: '',
        });
      } catch (err) {
        if (cancelled) return;
        setServerConfig({
          checked: true,
          enabled: false,
          publicKey: null,
          error: err?.response?.data?.message || err?.message || 'Could not reach the notification server.',
        });
      }

      if (cancelled) return;
      const permissionNow = getNotificationPermission();
      setPermission(permissionNow);
      const current = await getCurrentPushSubscription();
      if (cancelled) return;
      setPushSubscribed(Boolean(current));

      if (
        permissionNow === 'granted' &&
        config.enabled &&
        config.publicKey &&
        !isIOSNonStandalone()
      ) {
        const repaired = await syncPushSubscription({
          repair: true,
          publicKey: config.publicKey,
        });
        if (!cancelled) setPushSubscribed(Boolean(repaired));
      }

      try {
        const status = await fetchPushStatus();
        if (!cancelled) {
          setServerSubscriptions(
            typeof status.subscriptions === 'number' ? status.subscriptions : 0
          );
        }
      } catch {
        // Optional diagnostics.
      }
    };

    init();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // React to pushes delivered while the portal is open and to browser
  // subscription changes forwarded by the service worker.
  useEffect(() => {
    if (!userId || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return undefined;
    }

    const handleMessage = (event) => {
      const message = event.data;
      if (!message || typeof message !== 'object') return;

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
        if (id) setUnreadCount((count) => count + 1);
        refreshNotifications({ showBanners: false });
      } else if (message.type === 'NOTIFICATION_CLICK') {
        if (message.notificationId) markReadById(String(message.notificationId));
        refreshNotifications({ showBanners: false });
      } else if (message.type === 'PUSH_SUBSCRIPTION_CHANGE') {
        syncPushSubscription({ repair: true }).then((subscription) => {
          setPushSubscribed(Boolean(subscription));
        });
      }
    };

    navigator.serviceWorker.addEventListener('message', handleMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleMessage);
    };
  }, [userId, enqueueBanner, refreshNotifications, markReadById]);

  if (!user) return null;

  const handleEnablePush = async () => {
    setPushBusy(true);
    setPushError('');
    setPushMessage('');
    try {
      await subscribeToPush({ publicKey: serverConfig.publicKey || null });
      setPermission(getNotificationPermission());
      setPushSubscribed(true);
      setPushMessage('Push notifications are now enabled on this device.');
      try {
        const status = await fetchPushStatus();
        setServerSubscriptions(
          typeof status.subscriptions === 'number' ? status.subscriptions : null
        );
      } catch {
        // Optional diagnostics.
      }
    } catch (err) {
      setPermission(getNotificationPermission());
      setPushError(
        err?.response?.data?.message || err?.message || 'Could not enable push notifications.'
      );
    } finally {
      setPushBusy(false);
    }
  };

  const handleDisablePush = async () => {
    setPushBusy(true);
    setPushError('');
    setPushMessage('');
    try {
      const removed = await unsubscribeFromPush();
      setPushSubscribed(false);
      setPushMessage(removed ? 'Push notifications are disabled on this device.' : 'No push subscription was active on this device.');
      try {
        const status = await fetchPushStatus();
        setServerSubscriptions(
          typeof status.subscriptions === 'number' ? status.subscriptions : null
        );
      } catch {
        // Optional diagnostics.
      }
    } catch (err) {
      setPushError(err?.message || 'Could not disable push notifications.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleRetryPush = async () => {
    setPushBusy(true);
    setPushError('');
    setPushMessage('');
    try {
      await refreshPushState();
      if (
        isPushSupported() &&
        getNotificationPermission() === 'granted' &&
        !isIOSNonStandalone()
      ) {
        const subscription = await syncPushSubscription({ repair: true });
        setPushSubscribed(Boolean(subscription));
        setPermission(getNotificationPermission());
        if (subscription) setPushMessage('Push notifications are active on this device.');
      }
    } catch (err) {
      setPushError(err?.message || 'Could not refresh notification status.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleTestPush = async () => {
    setPushBusy(true);
    setPushError('');
    setPushMessage('');
    try {
      const result = await sendTestPush();
      setPushMessage(result.message || 'Test notification sent.');
      if (typeof result.subscriptions === 'number') {
        setServerSubscriptions(result.subscriptions);
      }
      refreshNotifications({ showBanners: true });
    } catch (err) {
      setPushError(
        err?.response?.data?.message || err?.message || 'Could not send a test notification.'
      );
    } finally {
      setPushBusy(false);
    }
  };

  const handleMarkAllRead = async () => {
    if (!unreadCount || markingAll) return;
    setMarkingAll(true);
    try {
      await API.post('/notifications/read-all');
      const now = new Date().toISOString();
      setNotifications((prev) =>
        prev.map((item) => (item.readAt ? item : { ...item, readAt: now }))
      );
      setUnreadCount(0);
    } catch {
      // Leave state intact; the next poll resyncs.
    } finally {
      setMarkingAll(false);
    }
  };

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

  const handleOpenNotification = (item) => {
    const id = String(item?._id || item?.id || '');
    if (id && !item.readAt) markReadById(id);
    setPanelOpen(false);
    openTarget(item?.url || '/');
  };

  const iosNeedsInstall = isIOSNonStandalone();
  const supportHint = getPushSupportHint();
  const pushReady =
    supported &&
    !iosNeedsInstall &&
    permission === 'granted' &&
    pushSubscribed &&
    serverConfig.enabled;

  const pushStatusLabel = !supported || iosNeedsInstall
    ? iosNeedsInstall
      ? 'Install app to enable'
      : 'Not supported here'
    : serverConfig.checked && !serverConfig.enabled
      ? 'Server push keys missing'
      : permission === 'denied'
        ? 'Blocked in browser settings'
        : pushSubscribed
          ? `Active on this device${typeof serverSubscriptions === 'number' && serverSubscriptions > 0 ? ` • ${serverSubscriptions} saved` : ''}`
          : permission === 'granted'
            ? 'Not subscribed yet'
            : 'Tap enable to allow';

  let pushStatusHint = '';
  if (pushError) {
    pushStatusHint = pushError;
  } else if (iosNeedsInstall || !supported) {
    pushStatusHint = supportHint;
  } else if (serverConfig.checked && !serverConfig.enabled) {
    pushStatusHint = `Push keys are missing on the server. Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT in the backend environment.${serverConfig.error ? ` (${serverConfig.error})` : ''}`;
  } else if (permission === 'denied') {
    pushStatusHint =
      'Notifications are blocked. Open your browser site settings, allow notifications for this portal, then tap Retry.';
  } else if (pushMessage) {
    pushStatusHint = pushMessage;
  }

  return (
    <>
      {/* WhatsApp-style in-app banner stack */}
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
                Tap to open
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

      {/* Floating bell + unread bubble + inbox/push panel */}
      <div
        className="fixed right-3 bottom-3 z-[70] flex flex-col items-end gap-3 sm:right-5 sm:bottom-5"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {panelOpen && (
          <section
            aria-label="Notifications"
            className="lm-notif-panel flex w-[min(24rem,calc(100vw-1.5rem))] flex-col overflow-hidden"
            style={{ maxHeight: 'min(74vh, 36rem)' }}
          >
            <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <BellAlertIcon className="h-5 w-5 shrink-0 text-orange-300" />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-100">Notifications</p>
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    {unreadCount > 0 ? `${unreadCount} unread` : "You're all caught up"}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={handleMarkAllRead}
                    disabled={markingAll}
                    className="rounded-lg px-2 py-1 text-[11px] font-semibold text-orange-300 transition-colors hover:bg-white/5 disabled:opacity-50"
                  >
                    {markingAll ? 'Working...' : 'Mark all read'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPanelOpen(false)}
                  aria-label="Close notifications"
                  className="lm-btn-icon !h-8 !w-8 !rounded-lg"
                >
                  <XMarkIcon className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 py-2">
              {notifications.length === 0 ? (
                <div className="lm-inset px-4 py-8 text-center">
                  <BellAlertIcon className="mx-auto h-8 w-8 text-slate-500" />
                  <p className="mt-2 text-xs font-semibold text-slate-300">
                    No notifications yet
                  </p>
                  <p className="mt-1 text-[11px] leading-snug text-slate-500">
                    Enrollment, marks, notices and assignment updates will appear here.
                  </p>
                </div>
              ) : (
                notifications.map((item) => {
                  const id = String(item._id || item.id);
                  const unread = !item.readAt;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => handleOpenNotification(item)}
                      className={`flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                        unread
                          ? 'border-orange-400/25 bg-orange-500/[0.07] hover:bg-orange-500/[0.12]'
                          : 'border-white/5 hover:bg-white/[0.04]'
                      }`}
                    >
                      <span
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.03] ${kindAccent(item.kind)}`}
                      >
                        <BellAlertIcon className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-start justify-between gap-2">
                          <span
                            className={`text-xs font-bold leading-snug ${unread ? 'text-slate-50' : 'text-slate-300'}`}
                          >
                            {item.title || 'Notification'}
                          </span>
                          {unread && (
                            <span
                              className="mt-1 h-2 w-2 shrink-0 rounded-full bg-orange-400 shadow-[0_0_8px_rgba(251,146,60,0.9)]"
                              aria-label="Unread"
                            />
                          )}
                        </span>
                        {item.body && (
                          <span className="mt-0.5 line-clamp-2 block text-[11px] leading-snug text-slate-400">
                            {item.body}
                          </span>
                        )}
                        <span className="mt-1 block text-[10px] font-medium text-slate-500">
                          {formatRelativeTime(item.createdAt)}
                        </span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="space-y-2 border-t border-white/10 bg-black/20 px-3 py-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-[11px] font-bold text-slate-200">
                    <span
                      className={`inline-block h-2 w-2 shrink-0 rounded-full ${pushReady ? 'bg-emerald-400' : 'bg-slate-500'}`}
                    />
                    Mobile push notifications
                  </p>
                  <p className="mt-0.5 truncate text-[10px] text-slate-400">
                    {pushStatusLabel}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {pushSubscribed && !iosNeedsInstall && supported && (
                    <button
                      type="button"
                      onClick={handleTestPush}
                      disabled={pushBusy}
                      title="Send a test notification"
                      className="lm-btn-ghost !px-2.5 !py-1.5 text-[10px] normal-case tracking-normal"
                    >
                      <PaperAirplaneIcon className="h-3.5 w-3.5" />
                      Test
                    </button>
                  )}
                  {supported &&
                    !iosNeedsInstall &&
                    permission !== 'denied' &&
                    !pushSubscribed &&
                    (!serverConfig.checked || serverConfig.enabled) && (
                    <button
                      type="button"
                      onClick={handleEnablePush}
                      disabled={pushBusy}
                      className="lm-btn-ghost !px-2.5 !py-1.5 text-[10px] normal-case tracking-normal"
                    >
                      <BellAlertIcon className="h-3.5 w-3.5 text-orange-300" />
                      {pushBusy ? 'Enabling...' : 'Enable'}
                    </button>
                  )}
                  {pushSubscribed && !iosNeedsInstall && supported && (
                    <button
                      type="button"
                      onClick={handleDisablePush}
                      disabled={pushBusy}
                      title="Disable push notifications on this device"
                      className="rounded-lg px-1.5 py-1 text-[10px] font-semibold text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200 disabled:opacity-50"
                    >
                      Off
                    </button>
                  )}
                  {supported && !iosNeedsInstall && (permission === 'denied' || (serverConfig.checked && !serverConfig.enabled)) && (
                    <button
                      type="button"
                      onClick={handleRetryPush}
                      disabled={pushBusy}
                      className="lm-btn-ghost !px-2.5 !py-1.5 text-[10px] normal-case tracking-normal"
                    >
                      <ArrowPathIcon className="h-3.5 w-3.5" />
                      Retry
                    </button>
                  )}
                </div>
              </div>
              {pushStatusHint && (
                <p
                  className={`text-[10px] leading-snug ${pushError || (serverConfig.checked && !serverConfig.enabled) || permission === 'denied' ? 'text-amber-300' : 'text-slate-400'}`}
                >
                  {pushStatusHint}
                </p>
              )}
            </div>
          </section>
        )}

        <button
          type="button"
          onClick={() => setPanelOpen((open) => !open)}
          aria-label={`Notifications${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`}
          aria-expanded={panelOpen}
          className="lm-notif-fab"
        >
          <BellAlertIcon className="h-6 w-6" />
          {unreadCount > 0 && (
            <span className="lm-notif-bubble">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>
      </div>
    </>
  );
};

export default NotificationCenter;
