import API from '../api/axios';

export const isPushSupported = () =>
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  'PushManager' in window &&
  'Notification' in window;

export const isIOS = () =>
  typeof navigator !== 'undefined' &&
  (/iphone|ipad|ipod/i.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

export const isStandalonePWA = () => {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.navigator.standalone === true
  );
};

export const isIOSNonStandalone = () => isIOS() && !isStandalonePWA();

export const getPushSupportHint = () => {
  if (typeof window === 'undefined') return '';
  if (isIOSNonStandalone()) {
    return 'On iPhone/iPad, tap Share → Add to Home Screen, open the installed app, then enable notifications here.';
  }
  if (!window.isSecureContext) {
    return 'Push notifications need the site to be opened over HTTPS.';
  }
  if (!isPushSupported()) {
    return 'This browser does not support Web Push. Use Chrome on Android, or install the app on iPhone/iPad (iOS 16.4+).';
  }
  return '';
};

export const getNotificationPermission = () => {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'denied';
  return Notification.permission;
};

export const registerServiceWorker = async () => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const registration = await navigator.serviceWorker.register('/sw.js', {
      updateViaCache: 'none',
    });
    // Check for a newer worker on every load so push fixes reach installed PWAs.
    registration.update().catch(() => {});
    return registration;
  } catch (err) {
    console.warn('Service worker registration failed:', err?.message || err);
    return null;
  }
};

const waitForActiveRegistration = async (timeoutMs = 8000) => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing?.active) return existing;
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => {
        window.setTimeout(() => resolve(existing || null), timeoutMs);
      }),
    ]);
  } catch {
    return null;
  }
};

const urlBase64ToUint8Array = (base64String) => {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
};

const subscriptionMatchesKey = (subscription, keyBytes) => {
  const existing = subscription?.options?.applicationServerKey;
  if (!existing) return true;
  let existingBytes = null;
  if (existing instanceof ArrayBuffer) {
    existingBytes = new Uint8Array(existing);
  } else if (ArrayBuffer.isView(existing)) {
    existingBytes = new Uint8Array(
      existing.buffer,
      existing.byteOffset,
      existing.byteLength
    );
  }
  if (!existingBytes || existingBytes.length !== keyBytes.length) return false;
  for (let i = 0; i < keyBytes.length; i += 1) {
    if (existingBytes[i] !== keyBytes[i]) return false;
  }
  return true;
};

const saveSubscription = async (subscription) =>
  API.post('/push/subscribe', { subscription: subscription.toJSON() });

export const fetchVapidConfig = async () => {
  const res = await API.get('/push/vapid-public-key');
  const data = res.data?.data || {};
  return {
    publicKey: data.publicKey || null,
    enabled: Boolean(data.enabled && data.publicKey),
  };
};

export const fetchVapidPublicKey = async () => (await fetchVapidConfig()).publicKey;

export const fetchPushStatus = async () => {
  const res = await API.get('/push/status');
  return res.data?.data || {};
};

export const sendTestPush = async () => {
  const res = await API.post('/push/test');
  return res.data?.data || {};
};

export const getCurrentPushSubscription = async () => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration?.pushManager) return null;
    return await registration.pushManager.getSubscription();
  } catch (err) {
    console.warn('Could not read push subscription:', err?.message || err);
    return null;
  }
};

export const subscribeToPush = async ({ publicKey = null } = {}) => {
  if (isIOSNonStandalone()) {
    throw new Error(getPushSupportHint());
  }
  if (!isPushSupported()) {
    throw new Error(getPushSupportHint() || 'Push notifications are not supported in this browser.');
  }
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    throw new Error('Push notifications require HTTPS.');
  }

  let permission = getNotificationPermission();
  if (permission === 'denied') {
    throw new Error(
      'Notifications are blocked for this site. Allow them in your browser/site settings, then try again.'
    );
  }
  if (permission !== 'granted') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    throw new Error('Notification permission was not granted.');
  }

  const registered = await registerServiceWorker();
  if (!registered) {
    throw new Error(
      'Service worker could not be registered. Make sure the site is served over HTTPS and reload.'
    );
  }
  const registration = await waitForActiveRegistration();
  if (!registration?.pushManager) {
    throw new Error('Service worker is not active yet. Reload the page and try again.');
  }

  let serverKey = publicKey;
  if (!serverKey) {
    const config = await fetchVapidConfig();
    serverKey = config.enabled ? config.publicKey : null;
  }
  if (!serverKey) {
    throw new Error(
      'Web Push is not configured on the server. Ask an admin to set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY.'
    );
  }

  const keyBytes = urlBase64ToUint8Array(serverKey);
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !subscriptionMatchesKey(subscription, keyBytes)) {
    await subscription.unsubscribe().catch(() => {});
    subscription = null;
  }
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes,
    });
  }

  await saveSubscription(subscription);
  return subscription;
};

// Re-save (and when needed, repair) the browser subscription after login or
// when permission was already granted. Never prompts for permission.
export const syncPushSubscription = async ({ repair = true, publicKey = null } = {}) => {
  if (
    !isPushSupported() ||
    getNotificationPermission() !== 'granted' ||
    isIOSNonStandalone()
  ) {
    return null;
  }
  try {
    const registered = await registerServiceWorker();
    if (!registered) return null;
    const registration = await waitForActiveRegistration();
    if (!registration?.pushManager) return null;

    let serverKey = publicKey;
    if (!serverKey) {
      try {
        const config = await fetchVapidConfig();
        serverKey = config.enabled ? config.publicKey : null;
      } catch {
        serverKey = null;
      }
    }
    if (!serverKey) return null;

    const keyBytes = urlBase64ToUint8Array(serverKey);
    let subscription = await registration.pushManager.getSubscription();
    if (subscription && !subscriptionMatchesKey(subscription, keyBytes)) {
      await subscription.unsubscribe().catch(() => {});
      subscription = null;
    }
    if (!subscription) {
      if (!repair) return null;
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes,
      });
    }

    await saveSubscription(subscription);
    return subscription;
  } catch (err) {
    console.warn('Push subscription sync failed:', err?.message || err);
    return null;
  }
};

export const unsubscribeFromPush = async () => {
  if (!isPushSupported()) return false;
  try {
    const registration = await waitForActiveRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) return false;
    try {
      await API.post('/push/unsubscribe', { endpoint: subscription.endpoint });
    } catch (err) {
      console.warn('Push unsubscribe request failed:', err?.message || err);
    }
    await subscription.unsubscribe();
    return true;
  } catch (err) {
    console.warn('Push unsubscribe failed:', err?.message || err);
    return false;
  }
};
