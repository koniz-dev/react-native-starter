import type { InternalAxiosRequestConfig } from 'axios';
import * as SecureStore from 'expo-secure-store';
import {
  authClients,
  authRefreshClients,
  authService,
  setAuthAdapter,
  type AuthAdapter,
} from '@/shared/session/authService';
import { logger } from '@/shared/lib/logger';
import {
  clearStoredSession,
  refreshAccessToken,
} from '@/shared/session/session';
import * as storage from '@/shared/storage/storage';
import { secureStore } from '@/testing';

const user = { id: 7, email: 'ada@example.com', name: 'Ada Lovelace' };

/** A backend whose login returns { jwt, profile: { uid, mail, displayName } }. */
function fakeAdapter(overrides: Partial<AuthAdapter> = {}): AuthAdapter {
  return {
    login: jest.fn(async () => ({
      token: 'fake-token',
      user: { uid: 7, mail: 'ada@example.com', displayName: 'Ada Lovelace' },
    })),
    normalizeUser: jest.fn((raw: unknown) => {
      const data = raw as { uid?: number; mail?: string; displayName?: string };
      if (!data.uid || !data.mail) throw new Error('incomplete user');
      return { id: data.uid, email: data.mail, name: data.displayName ?? '' };
    }),
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  jest.spyOn(storage, 'setItem').mockResolvedValue(undefined);
  jest.spyOn(storage, 'removeItem').mockResolvedValue(undefined);
  jest.mocked(SecureStore.isAvailableAsync).mockResolvedValue(true);
});

afterEach(() => setAuthAdapter(null));

describe('authService with an adapter', () => {
  it('signs in through the adapter and stores the token and normalized user', async () => {
    const adapter = fakeAdapter();
    setAuthAdapter(adapter);

    await expect(
      authService.login({ username: 'ada', password: 'secret' })
    ).resolves.toEqual({ token: 'fake-token', user });

    expect(adapter.login).toHaveBeenCalledWith(
      { username: 'ada', password: 'secret' },
      authClients
    );
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
      'auth_token',
      'fake-token'
    );
    expect(storage.setItem).toHaveBeenCalledWith('user_data', user);
  });

  it('rejects a response without a token and stores nothing', async () => {
    setAuthAdapter(
      fakeAdapter({ login: async () => ({ token: '', user: { uid: 7 } }) })
    );

    await expect(
      authService.login({ username: 'ada', password: 'secret' })
    ).rejects.toThrow('access token');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('rejects an incomplete user and stores nothing', async () => {
    setAuthAdapter(
      fakeAdapter({ login: async () => ({ token: 't', user: { uid: 7 } }) })
    );

    await expect(
      authService.login({ username: 'ada', password: 'secret' })
    ).rejects.toThrow('incomplete user');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('passes on a failed login and stores nothing', async () => {
    setAuthAdapter(
      fakeAdapter({
        login: async () => {
          throw new Error('Invalid credentials');
        },
      })
    );

    await expect(
      authService.login({ username: 'ada', password: 'wrong' })
    ).rejects.toThrow('Invalid credentials');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });

  it('does not sign in when protected storage is unavailable', async () => {
    setAuthAdapter(fakeAdapter());
    jest.mocked(SecureStore.isAvailableAsync).mockResolvedValue(false);

    await expect(
      authService.login({ username: 'ada', password: 'secret' })
    ).rejects.toThrow('Secure storage is unavailable');
    expect(storage.setItem).not.toHaveBeenCalledWith(
      'user_data',
      expect.anything()
    );
  });

  it('reads and deletes only the token through protected storage', async () => {
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue('fake-token');

    await expect(authService.isAuthenticated()).resolves.toBe(true);
    await authService.logout();

    expect(SecureStore.getItemAsync).toHaveBeenCalledWith('auth_token');
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('auth_token');
    expect(storage.removeItem).toHaveBeenCalledWith('user_data');
  });

  it("calls the adapter's logout while the token is still stored, then clears the session", async () => {
    // The stateful store: a deleted token reads back as null.
    secureStore.set('auth_token', 'fake-token');
    let tokenDuringLogout: string | null = 'unset';
    let deletesBeforeLogout = -1;
    const logout = jest.fn(async () => {
      // Recorded here and asserted below: authService.logout catches what
      // this callback throws, so an expect() here could never fail the test.
      tokenDuringLogout = await SecureStore.getItemAsync('auth_token');
      deletesBeforeLogout = jest.mocked(SecureStore.deleteItemAsync).mock.calls
        .length;
    });
    setAuthAdapter(fakeAdapter({ logout }));

    await authService.logout();

    expect(logout).toHaveBeenCalledWith(authClients);
    expect(tokenDuringLogout).toBe('fake-token');
    expect(deletesBeforeLogout).toBe(0);
    expect(secureStore.has('auth_token')).toBe(false);
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('auth_token');
    expect(storage.removeItem).toHaveBeenCalledWith('user_data');
  });

  it('logs a failed adapter logout and signs out anyway', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    setAuthAdapter(
      fakeAdapter({
        logout: async () => {
          throw new Error('Network Error');
        },
      })
    );

    await expect(authService.logout()).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(
      'Signing out on the auth backend failed',
      {
        error: 'Network Error',
      }
    );
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('auth_token');
    expect(storage.removeItem).toHaveBeenCalledWith('user_data');
  });

  it('leaves a newer session alone when the session ended while the adapter signed out', async () => {
    secureStore.set('auth_token', 'token-a');
    let finishLogout!: () => void;
    setAuthAdapter(
      fakeAdapter({
        login: jest.fn(async () => ({
          token: 'token-b',
          user: { uid: 8, mail: 'b@example.com' },
        })),
        logout: () => new Promise<void>(resolve => (finishLogout = resolve)),
      })
    );

    const signingOut = authService.logout();
    // Meanwhile the session expires (a 401) and B signs in.
    await clearStoredSession();
    await authService.login({ username: 'b', password: 'p' });
    finishLogout();
    await signingOut;

    expect(secureStore.get('auth_token')).toBe('token-b');
    expect(
      jest
        .mocked(storage.removeItem)
        .mock.calls.filter(([key]) => key === 'user_data')
    ).toHaveLength(1); // the expiry's
  });

  it('still clears the session when the expiry failed to clear it while the adapter signed out', async () => {
    secureStore.set('auth_token', 'token-a');
    let finishLogout!: () => void;
    setAuthAdapter(
      fakeAdapter({
        logout: () => new Promise<void>(resolve => (finishLogout = resolve)),
      })
    );

    const signingOut = authService.logout();
    // Meanwhile the session expires, but the Keychain is locked.
    jest
      .mocked(SecureStore.deleteItemAsync)
      .mockRejectedValueOnce(new Error('locked'));
    await expect(clearStoredSession()).rejects.toThrow('locked');
    finishLogout();
    await signingOut;

    expect(secureStore.get('auth_token')).toBeUndefined();
  });

  it('reloads the user with fetchUser when the adapter has it', async () => {
    setAuthAdapter(
      fakeAdapter({
        fetchUser: async () => ({ uid: 7, mail: 'ada@example.com' }),
      })
    );

    await expect(authService.fetchProfile()).resolves.toEqual({
      id: 7,
      email: 'ada@example.com',
      name: '',
    });
    expect(storage.setItem).toHaveBeenCalledWith('user_data', {
      id: 7,
      email: 'ada@example.com',
      name: '',
    });
  });

  it('returns the stored user when the adapter cannot fetch one', async () => {
    setAuthAdapter(fakeAdapter());
    jest.spyOn(storage, 'getItem').mockResolvedValue(user);

    await expect(authService.fetchProfile()).resolves.toEqual(user);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('discards an older cached profile read when another load starts', async () => {
    setAuthAdapter(fakeAdapter());
    let finishRead!: (value: typeof user) => void;
    const reading = new Promise<typeof user>(resolve => (finishRead = resolve));
    const newer = { ...user, name: 'Updated Ada' };
    jest
      .spyOn(storage, 'getItem')
      .mockReturnValueOnce(reading)
      .mockResolvedValueOnce(newer);
    const first = authService.fetchProfile();
    await expect(authService.fetchProfile()).resolves.toEqual(newer);
    finishRead(user);
    await expect(first).resolves.toBeNull();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'discards a cached profile read across sign-out (sign in again: %s)',
    async signInAgain => {
      setAuthAdapter(fakeAdapter());
      await authService.login({ username: 'ada', password: 'p' });
      let finishRead!: (value: typeof user) => void;
      const read = new Promise<typeof user>(resolve => (finishRead = resolve));
      jest.spyOn(authService, 'getCurrentUser').mockReturnValueOnce(read);

      const fetching = authService.fetchProfile();
      await authService.logout();
      if (signInAgain) {
        await authService.login({ username: 'ada', password: 'p' });
      }
      finishRead(user);

      await expect(fetching).resolves.toBeNull();
    }
  );

  it("uses the adapter's refresh as the HTTP client's refresh handler and stores the new token", async () => {
    const refresh = jest.fn(async () => 'refreshed-token');
    setAuthAdapter(fakeAdapter({ refresh }));

    await expect(refreshAccessToken()).resolves.toBe('refreshed-token');
    expect(refresh).toHaveBeenCalledWith(authRefreshClients);
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
      'auth_token',
      'refreshed-token'
    );

    setAuthAdapter(fakeAdapter());
    await expect(refreshAccessToken()).resolves.toBeNull();
  });

  it('keeps the session when the refreshed token cannot be stored', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    jest
      .mocked(SecureStore.setItemAsync)
      .mockRejectedValueOnce(new Error('User interaction is not allowed.'));
    setAuthAdapter(fakeAdapter({ refresh: async () => 'refreshed-token' }));

    // The request is retried with the new token; nothing signs the user out.
    await expect(refreshAccessToken()).resolves.toBe('refreshed-token');
    expect(warn).toHaveBeenCalledWith('Storing the refreshed token failed', {
      error: 'User interaction is not allowed.',
    });
  });
});

describe('without an adapter', () => {
  it('reports that sign-in is not configured', async () => {
    setAuthAdapter(null);

    await expect(
      authService.login({ username: 'ada', password: 'secret' })
    ).rejects.toThrow('Sign-in is not configured');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });
});

describe('auth backend clients', () => {
  const originalAdapter = authClients.public.defaults.adapter;

  afterEach(() => {
    authClients.public.defaults.adapter = originalAdapter;
  });

  it('neither store nor send cookies', () => {
    expect(authClients.public.defaults.withCredentials).toBe(false);
    expect(authClients.authenticated.defaults.withCredentials).toBe(false);
  });

  it('send the login request with withCredentials disabled', async () => {
    let requestConfig: InternalAxiosRequestConfig | undefined;
    authClients.public.defaults.adapter = async config => {
      requestConfig = config;
      return {
        data: { token: 't' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    };
    setAuthAdapter(
      fakeAdapter({
        login: async (credentials, { public: http }) => {
          const { data } = await http.post<{ token: string }>(
            '/session',
            credentials
          );
          return { token: data.token, user: { uid: 7, mail: 'a@b.c' } };
        },
      })
    );

    await authService.login({ username: 'ada', password: 'secret' });

    expect(requestConfig?.url).toBe('/session');
    expect(requestConfig?.withCredentials).toBe(false);
  });
});
