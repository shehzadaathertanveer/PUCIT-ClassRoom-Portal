import { useEffect, useState } from 'react';
import { BellAlertIcon } from '@heroicons/react/24/outline';
import { useAuth } from '../context/AuthContext';
import {
  getNotificationPermission,
  isPushSupported,
  registerServiceWorker,
  subscribeToPush,
  syncPushSubscription,
} from '../utils/pushNotifications';

// Minimal opt-in trigger for Web Push. Uses the existing lm-* theme tokens and
// only appears while the browser permission is still undecided.
const PushNotificationToggle = () => {
  const { user } = useAuth();
  const [supported, setSupported] = useState(false);
  const [permission, setPermission] = useState('default');
  const [subscribing, setSubscribing] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const init = async () => {
      if (!isPushSupported()) return;
      if (active) setSupported(true);
      await registerServiceWorker();
      if (active) setPermission(getNotificationPermission());
      if (user && getNotificationPermission() === 'granted') {
        await syncPushSubscription();
      }
    };
    init();
    return () => {
      active = false;
    };
  }, [user]);

  if (!user || !supported || permission !== 'default' || dismissed) return null;

  const handleEnable = async () => {
    setSubscribing(true);
    setError('');
    try {
      await subscribeToPush();
      setPermission(getNotificationPermission());
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Could not enable notifications.');
      setPermission(getNotificationPermission());
    } finally {
      setSubscribing(false);
    }
  };

  return (
    <div className="fixed bottom-4 right-4 z-[60] lm-card flex max-w-[calc(100vw-2rem)] items-center gap-2 px-3 py-2 shadow-chrome">
      <button
        type="button"
        onClick={handleEnable}
        disabled={subscribing}
        className="lm-btn-ghost !px-3 !py-2 normal-case tracking-normal text-xs"
      >
        <BellAlertIcon className="lm-ico text-orange-300" />
        {subscribing ? 'Enabling...' : 'Enable Notifications'}
      </button>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label="Dismiss notification prompt"
        className="rounded-lg px-1.5 py-1 text-xs text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-100"
      >
        ×
      </button>
      {error && <span className="sr-only">{error}</span>}
    </div>
  );
};

export default PushNotificationToggle;
