import axios from 'axios';
import { create } from 'zustand';
import { clearAllPiiCaches } from '../routes/messages/chat-cache';

export type UserRole = 'Super_Admin' | 'Admin';

export interface User {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
}

const getApiBaseUrl = (): string => {
  const raw = (import.meta.env.VITE_API_BASE_URL as string) || 'http://127.0.0.1:3000/api/v1';
  const clean = raw.trim().replace(/\/+$/, '');
  return clean.endsWith('/api/v1') ? clean : `${clean}/api/v1`;
};

interface AuthState {
  user: User | null;
  activeRole: UserRole | null;
  accessToken: string | null;
  isAuthenticated: boolean;
  isHydrating: boolean;
  setUser: (user: User, accessToken: string) => void;
  clearSession: () => void;
  setTokens: (accessToken: string) => void;
  hydrateSession: () => Promise<void>;
  switchRole: (role: UserRole) => void;
}

const SESSION_HINT_KEY = 'wt_has_session';

const setSessionHint = (active: boolean): void => {
  try {
    if (typeof window === 'undefined') return;
    if (active) {
      window.localStorage.setItem(SESSION_HINT_KEY, '1');
    } else {
      window.localStorage.removeItem(SESSION_HINT_KEY);
    }
  } catch {
    // ignore storage errors
  }
};

const hasSessionHint = (): boolean => {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(SESSION_HINT_KEY) === '1';
  } catch {
    return false;
  }
};

export const useAuthStore = create<AuthState>()((set, get) => ({
  user: null,
  activeRole: null,
  accessToken: null,
  isAuthenticated: false,
  isHydrating: true,
  setUser: (user: User, accessToken: string) => {
    setSessionHint(true);
    set({
      user,
      activeRole: user.role,
      accessToken,
      isAuthenticated: true,
      isHydrating: false,
    });
  },
  clearSession: () => {
    const token = get().accessToken;
    setSessionHint(false);
    set({
      user: null,
      activeRole: null,
      accessToken: null,
      isAuthenticated: false,
      isHydrating: false,
    });
    void clearAllPiiCaches();
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('wt:logout'));
      }
    } catch {
      // ignore event dispatch errors in non-browser environments
    }
    void axios
      .post(
        `${getApiBaseUrl()}/auth/logout`,
        {},
        {
          withCredentials: true,
          timeout: 5000,
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        },
      )
      .catch(() => {
        // Ignore network/401 errors when clearing session
      });
  },
  setTokens: (accessToken: string) => {
    setSessionHint(true);
    set({
      accessToken,
      isAuthenticated: true,
    });
  },
  hydrateSession: async () => {
    let legacyRefreshToken: string | undefined;
    try {
      const rawLegacy = window.localStorage.getItem('wt_auth_session');
      if (rawLegacy) {
        const parsed = JSON.parse(rawLegacy) as { state?: { refreshToken?: string } };
        if (typeof parsed?.state?.refreshToken === 'string' && parsed.state.refreshToken.trim()) {
          legacyRefreshToken = parsed.state.refreshToken.trim();
        }
        window.localStorage.removeItem('wt_auth_session');
      }
    } catch {
      try {
        window.localStorage.removeItem('wt_auth_session');
      } catch {
        // ignore
      }
    }
    if (get().isAuthenticated && get().accessToken) {
      set({ isHydrating: false });
      return;
    }
    if (!legacyRefreshToken && !hasSessionHint()) {
      set({
        user: null,
        activeRole: null,
        accessToken: null,
        isAuthenticated: false,
        isHydrating: false,
      });
      return;
    }
    try {
      const baseUrl = getApiBaseUrl();
      const { data } = await axios.post<{ accessToken: string }>(
        `${baseUrl}/auth/refresh`,
        legacyRefreshToken ? { refreshToken: legacyRefreshToken } : {},
        { withCredentials: true, timeout: 10000 },
      );
      const { data: user } = await axios.get<User>(`${baseUrl}/auth/me`, {
        withCredentials: true,
        timeout: 10000,
        headers: { Authorization: `Bearer ${data.accessToken}` },
      });
      set({
        user,
        activeRole: user.role,
        accessToken: data.accessToken,
        isAuthenticated: true,
        isHydrating: false,
      });
    } catch {
      setSessionHint(false);
      set({
        user: null,
        activeRole: null,
        accessToken: null,
        isAuthenticated: false,
        isHydrating: false,
      });
    }
  },
  switchRole: (role: UserRole) =>
    set((state) => {
      if (!state.user) return state;
      return {
        activeRole: role,
        user: { ...state.user, role },
      };
    }),
}));
