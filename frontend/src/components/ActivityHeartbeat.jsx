import { useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import API from '../api/axios';

const HEARTBEAT_INTERVAL_MS = 60 * 1000;
const MIN_PING_GAP_MS = 40 * 1000;

// Keeps the admin Activity Log accurate while a user has the portal open.
// Navigation and button clicks already hit protected APIs, but someone who is
// simply reading a page would otherwise age out of the "active" window. This
// sends a tiny authenticated ping while the tab is visible.
const ActivityHeartbeat = () => {
  const { user } = useAuth();
  const userId = user?._id ? String(user._id) : '';
  const lastPingAtRef = useRef(0);

  useEffect(() => {
    if (!userId) return undefined;

    let cancelled = false;
    let inFlight = false;

    const ping = ({ force = false } = {}) => {
      if (cancelled || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (!force && now - lastPingAtRef.current < MIN_PING_GAP_MS) return;
      lastPingAtRef.current = now;
      inFlight = true;
      API.post('/auth/activity')
        .catch(() => {
          // Presence is best-effort; never surface network errors to the user.
        })
        .finally(() => {
          inFlight = false;
        });
    };

    ping({ force: true });

    const intervalId = window.setInterval(() => ping(), HEARTBEAT_INTERVAL_MS);
    const handleVisible = () => {
      if (document.visibilityState === 'visible') ping();
    };
    const handleFocus = () => ping();

    document.addEventListener('visibilitychange', handleVisible);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleFocus);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisible);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleFocus);
    };
  }, [userId]);

  return null;
};

export default ActivityHeartbeat;
