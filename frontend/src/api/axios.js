import axios from 'axios';

const RAW_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api/v1';
const BASE_URL = String(RAW_BASE_URL).trim().replace(/\/+$/, '');

const MAX_GET_RETRIES = 2;
const RETRYABLE_METHODS = new Set(['get', 'head', 'options']);
const RETRYABLE_STATUSES = new Set([502, 504]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isRetryableError = (error) => {
  const config = error?.config;
  if (!config || config.skipRetry) return false;
  if (axios.isCancel?.(error) || error.code === 'ERR_CANCELED') return false;

  const method = String(config.method || 'get').toLowerCase();
  if (!RETRYABLE_METHODS.has(method)) return false;

  // Never retry explicit maintenance mode 503 responses
  if (error.response?.status === 503 && error.response?.data?.isUnderMaintenance) {
    return false;
  }

  if (!error.response) {
    // If browser is definitely offline, retrying immediately won't help
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    return true;
  }

  return RETRYABLE_STATUSES.has(error.response.status) || error.response.status === 503;
};

const API = axios.create({
  // Pulls base URL from your frontend .env file, with a secure localhost fallback
  baseURL: BASE_URL,
  timeout: 30000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// 1. Request Interceptor: Automatically attach the JWT token to outgoing requests
API.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

let redirectingToLogin = false;

const clearPortalAuthAndCache = () => {
  localStorage.removeItem('token');
  localStorage.removeItem('user');
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      for (let i = window.sessionStorage.length - 1; i >= 0; i -= 1) {
        const k = window.sessionStorage.key(i);
        if (k && k.startsWith('lm-cache:v1:')) window.sessionStorage.removeItem(k);
      }
    }
  } catch {
    // Ignore storage access errors.
  }
};

// 2. Response Interceptor: Retry transient GET connectivity failures & handle auth/errors
API.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error?.config;

    if (isRetryableError(error)) {
      config.__retryCount = config.__retryCount || 0;
      if (config.__retryCount < MAX_GET_RETRIES) {
        config.__retryCount += 1;
        const delayMs = 700 * config.__retryCount;
        await sleep(delayMs);
        return API.request(config);
      }
    }

    if (error.response) {
      // Clear storage and redirect to login if unauthorized/token expired
      const isAuthEndpoint = error.config?.url?.includes('/auth/login') ||
                             error.config?.url?.includes('/auth/verify') ||
                             error.config?.url?.includes('/auth/forgot') ||
                             error.config?.url?.includes('/auth/reset');
      const isAuthPage = ['/login', '/register', '/otp-verify', '/forgot-password', '/verify-recovery-otp', '/reset-password'].includes(window.location.pathname);

      if (error.response.status === 401 && !isAuthEndpoint && !isAuthPage) {
        clearPortalAuthAndCache();
        if (!redirectingToLogin) {
          redirectingToLogin = true;
          window.location.href = '/login';
        }
      }

      // Log or catch global maintenance mode trigger
      if (error.response.status === 503 && error.response.data?.isUnderMaintenance) {
        console.warn("Portal is currently under maintenance mode.");
      }
    } else if (!axios.isCancel?.(error) && error.code !== 'ERR_CANCELED') {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        error.message = 'You appear to be offline. Please check your internet connection and try again.';
      } else if (error.code === 'ECONNABORTED' || String(error.message || '').toLowerCase().includes('timeout')) {
        error.message = 'Server took too long to respond (it may be waking up). Please try again.';
      } else if (!error.message || error.message === 'Network Error') {
        error.message = 'Unable to reach the server. Please check your connection and retry.';
      }
    }
    return Promise.reject(error);
  }
);

export default API;