import { describe, it, expect, beforeEach, vi } from 'vitest';
import axios from 'axios';
import { useAuthStore, type User } from '../stores/auth.store';

vi.mock('idb-keyval', () => ({
  get: vi.fn(async () => undefined),
  set: vi.fn(async () => undefined),
  clear: vi.fn(async () => undefined),
}));

const sampleUser: User = {
  id: 'usr-1',
  email: 'admin@wealthtransformers.in',
  fullName: 'Compliance Admin',
  role: 'Admin',
};

describe('useAuthStore', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
    useAuthStore.setState({
      user: null,
      activeRole: null,
      accessToken: null,
      isAuthenticated: false,
      isHydrating: true,
    });
  });

  it('keeps accessToken strictly in memory and never persists it to localStorage', () => {
    const secretJwt = 'eyJhbGciOiJIUzI1NiJ9.memory-only-token.sig';
    useAuthStore.getState().setUser(sampleUser, secretJwt);

    const state = useAuthStore.getState();
    expect(state.accessToken).toBe(secretJwt);
    expect(state.isAuthenticated).toBe(true);
    expect(state.user?.email).toBe(sampleUser.email);

    // Only the non-sensitive boolean hint 'wt_has_session' is written to localStorage
    expect(window.localStorage.getItem('wt_has_session')).toBe('1');
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i)!;
      const value = window.localStorage.getItem(key) || '';
      expect(value).not.toContain(secretJwt);
      expect(value).not.toContain(sampleUser.email);
    }

    const rotatedJwt = 'eyJhbGciOiJIUzI1NiJ9.rotated-token.sig';
    useAuthStore.getState().setTokens(rotatedJwt);
    expect(useAuthStore.getState().accessToken).toBe(rotatedJwt);
    expect(window.localStorage.getItem('wt_auth_session')).toBeNull();
  });

  it('skips /auth/refresh during hydrateSession when wt_has_session hint is absent', async () => {
    const postSpy = vi.spyOn(axios, 'post');
    await useAuthStore.getState().hydrateSession();

    expect(postSpy).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useAuthStore.getState().isHydrating).toBe(false);
  });

  it('hydrates session via /auth/refresh + /auth/me when wt_has_session is "1"', async () => {
    window.localStorage.setItem('wt_has_session', '1');
    const postSpy = vi
      .spyOn(axios, 'post')
      .mockResolvedValueOnce({ data: { accessToken: 'hydrated-jwt-token' } });
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValueOnce({ data: sampleUser });

    await useAuthStore.getState().hydrateSession();

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy.mock.calls[0][0]).toMatch(/\/auth\/refresh$/);
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(getSpy.mock.calls[0][0]).toMatch(/\/auth\/me$/);

    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(true);
    expect(state.accessToken).toBe('hydrated-jwt-token');
    expect(state.user).toEqual(sampleUser);
    expect(state.isHydrating).toBe(false);
  });

  it('clears wt_has_session hint when refresh fails during hydrateSession', async () => {
    window.localStorage.setItem('wt_has_session', '1');
    vi.spyOn(axios, 'post').mockRejectedValueOnce(new Error('401 Unauthorized'));

    await useAuthStore.getState().hydrateSession();

    expect(window.localStorage.getItem('wt_has_session')).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useAuthStore.getState().isHydrating).toBe(false);
  });

  it('removes wt_has_session and clears in-memory token on clearSession', () => {
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    useAuthStore.getState().setUser(sampleUser, 'active-token');
    expect(window.localStorage.getItem('wt_has_session')).toBe('1');

    useAuthStore.getState().clearSession();

    expect(window.localStorage.getItem('wt_has_session')).toBeNull();
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
    expect(postSpy).toHaveBeenCalledTimes(1);
  });
});
