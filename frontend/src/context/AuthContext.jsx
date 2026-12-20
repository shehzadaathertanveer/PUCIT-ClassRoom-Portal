import { createContext, useContext, useState, useEffect } from 'react';
import API from '../api/axios';
import { clearCacheByPrefix } from '../utils/dataCache';

const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [maintenance, setMaintenance] = useState({
    isUnderMaintenance: false,
    message: '',
    estimatedEnd: null,
  });

  useEffect(() => {
    let alive = true;

    const initializeAuth = async () => {
      const token = localStorage.getItem('token');
      const storedUser = localStorage.getItem('user');

      // Optimistically hydrate from storage and unblock routing immediately so
      // cached dashboards/rooms paint at once while session & maintenance
      // checks run in parallel in the background.
      let hydrated = false;
      if (token && storedUser) {
        try {
          const parsed = JSON.parse(storedUser);
          if (parsed && typeof parsed === 'object') {
            setUser(parsed);
            hydrated = true;
          }
        } catch (e) {
          console.error("Failed to parse stored user:", e);
        }
      }

      if (hydrated) {
        setLoading(false);
      }

      const maintPromise = API.get('/auth/maintenance/status', { timeout: 20000 })
        .then((maintRes) => {
          if (alive && maintRes.data?.data) {
            setMaintenance(maintRes.data.data);
          }
        })
        .catch((err) => {
          console.warn("Could not fetch maintenance status:", err.message);
        });

      const mePromise = token
        ? API.get('/auth/me', { timeout: 25000 })
            .then((res) => {
              if (alive && res.data?.data?.user) {
                const freshUser = res.data.data.user;
                localStorage.setItem('user', JSON.stringify(freshUser));
                setUser(freshUser);
              }
            })
            .catch((err) => {
              console.warn("Session validation failed or token expired:", err?.response?.data?.message || err.message);
              if (alive && err.response?.status === 401) {
                localStorage.removeItem('token');
                localStorage.removeItem('user');
                setUser(null);
              }
            })
        : Promise.resolve();

      await Promise.all([maintPromise, mePromise]);
      if (alive) setLoading(false);
    };

    initializeAuth();
    return () => { alive = false; };
  }, []);

  const login = (userData, token) => {
    localStorage.setItem('token', token);
    localStorage.setItem('user', JSON.stringify(userData));
    setUser(userData);
  };

  // Function to safely update user state & localStorage after profile/email verification changes
  const updateUser = (userData) => {
    localStorage.setItem('user', JSON.stringify(userData));
    setUser(userData);
  };

  const logout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    clearCacheByPrefix('dashboard:');
    setUser(null);
    window.location.href = '/login';
  };

  return (
    <AuthContext.Provider value={{ user, login, updateUser, logout, loading, maintenance, setMaintenance }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);