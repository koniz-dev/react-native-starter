import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { logger } from '@/shared/lib/logger';
import {
  authService,
  setAuthAdapter,
  type AuthAdapter,
} from '@/shared/session/authService';
import { emitSessionExpired } from '@/shared/session/session';
import { SessionProvider, useSession } from '@/shared/session/SessionProvider';
import { STORAGE_KEYS } from '@/shared/storage/storage';
import { secureStore } from '@/testing';

/** An adapter whose logout waits until the test finishes it. */
function slowLogoutAdapter() {
  const finishers: (() => void)[] = [];
  const adapter: AuthAdapter = {
    login: async ({ username }) => ({
      token: `token-${username}`,
      user: { id: username, email: `${username}@example.com`, name: username },
    }),
    normalizeUser: raw => raw as { id: string; email: string; name: string },
    logout: jest.fn(
      () => new Promise<void>(resolve => finishers.push(() => resolve()))
    ),
  };
  return { adapter, finishLogout: () => finishers.shift()?.() };
}

/** A promise the test settles. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <SessionProvider>{children}</SessionProvider>
);

async function renderSession() {
  const hook = await renderHook(() => useSession(), { wrapper });
  await waitFor(() =>
    expect(hook.result.current.session.status).toBe('signedOut')
  );
  return hook;
}

afterEach(() => {
  setAuthAdapter(null);
  jest.restoreAllMocks();
});

describe('SessionProvider sign-out', () => {
  it('is busy while signing out, and repeated calls share one sign-out', async () => {
    const { adapter, finishLogout } = slowLogoutAdapter();
    setAuthAdapter(adapter);
    const { result } = await renderSession();
    await act(() => result.current.signIn({ username: 'a', password: 'p' }));

    let first!: Promise<void>;
    let second!: Promise<void>;
    await act(() => {
      first = result.current.signOut();
      second = result.current.signOut();
    });
    expect(second).toBe(first);
    expect(result.current.signingOut).toBe(true);
    expect(result.current.session.status).toBe('signedIn');

    await act(async () => {
      finishLogout();
      await first;
    });
    expect(adapter.logout).toHaveBeenCalledTimes(1);
    expect(result.current.signingOut).toBe(false);
    expect(result.current.session.status).toBe('signedOut');
    expect(secureStore.has(STORAGE_KEYS.AUTH_TOKEN)).toBe(false);
  });

  it('does not end a session that started while an earlier sign-out was pending', async () => {
    const { adapter, finishLogout } = slowLogoutAdapter();
    setAuthAdapter(adapter);
    const { result } = await renderSession();
    await act(() => result.current.signIn({ username: 'a', password: 'p' }));

    let pending!: Promise<void>;
    await act(() => {
      pending = result.current.signOut();
    });
    // A's session expires (a 401) while the backend is slow to sign out, and
    // B signs in from the Login screen.
    await act(async () => {
      emitSessionExpired();
    });
    expect(result.current.session.status).toBe('signedOut');
    await act(() => result.current.signIn({ username: 'b', password: 'p' }));
    expect(result.current.signingOut).toBe(false);

    await act(async () => {
      finishLogout();
      await pending;
    });
    expect(result.current.session).toMatchObject({
      status: 'signedIn',
      user: { id: 'b' },
    });
    expect(secureStore.get(STORAGE_KEYS.AUTH_TOKEN)).toBe('token-b');

    // B's own sign-out is a new one, not A's finished one.
    let own!: Promise<void>;
    await act(() => {
      own = result.current.signOut();
    });
    await act(async () => {
      finishLogout();
      await own;
    });
    expect(adapter.logout).toHaveBeenCalledTimes(2);
    expect(result.current.session.status).toBe('signedOut');
  });

  it('never rejects: a failure is logged and the user is signed out', async () => {
    const error = jest.spyOn(logger, 'error').mockImplementation(() => {});
    setAuthAdapter({ ...slowLogoutAdapter().adapter, logout: undefined });
    const { result } = await renderSession();
    await act(() => result.current.signIn({ username: 'a', password: 'p' }));
    const failure = new Error('Keychain unavailable');
    jest.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(failure);

    await act(() => result.current.signOut());

    expect(error).toHaveBeenCalledWith('Signing out failed', failure);
    expect(result.current.session.status).toBe('signedOut');
    expect(result.current.signingOut).toBe(false);
    expect(await authService.isAuthenticated()).toBe(false);
  });
});

describe('SessionProvider cold-start restore', () => {
  it('does not clear a new session when an older restore finishes without a token', async () => {
    setAuthAdapter({ ...slowLogoutAdapter().adapter, logout: undefined });
    const read = deferred<boolean>();
    jest
      .spyOn(authService, 'isAuthenticated')
      .mockReturnValueOnce(read.promise);
    const { result } = await renderHook(() => useSession(), { wrapper });
    // Wait for restore to reach the token read before signing in.
    await waitFor(() => expect(authService.isAuthenticated).toHaveBeenCalled());
    await act(() => result.current.signIn({ username: 'b', password: 'p' }));
    await act(async () => read.resolve(false));

    expect(result.current.session).toMatchObject({
      status: 'signedIn',
      user: { id: 'b' },
    });
    expect(secureStore.get(STORAGE_KEYS.AUTH_TOKEN)).toBe('token-b');
    expect(await authService.isAuthenticated()).toBe(true);
  });

  // The stored session is read while the app shows the splash screen; a slow
  // read (a Keychain read on a locked device) can resolve after the session
  // changed, and must not overwrite that change.
  it('does not sign out a user who signed in before the stored session was read', async () => {
    const error = jest.spyOn(logger, 'error').mockImplementation(() => {});
    setAuthAdapter(slowLogoutAdapter().adapter);
    const read = deferred<boolean>();
    jest.spyOn(authService, 'isAuthenticated').mockReturnValue(read.promise);
    const { result } = await renderHook(() => useSession(), { wrapper });
    expect(result.current.session.status).toBe('loading');

    await act(() => result.current.signIn({ username: 'a', password: 'p' }));
    // The late read fails, which restores "signed out".
    const failure = new Error('Keychain unavailable');
    await act(async () => {
      read.reject(failure);
    });

    expect(error).toHaveBeenCalledWith('Restoring the session failed', failure);
    expect(result.current.session).toMatchObject({
      status: 'signedIn',
      user: { id: 'a' },
    });
  });

  it('does not sign back in a session that expired before the stored session was read', async () => {
    const read = deferred<boolean>();
    jest.spyOn(authService, 'isAuthenticated').mockReturnValue(read.promise);
    jest
      .spyOn(authService, 'getCurrentUser')
      .mockResolvedValue({ id: 'a', email: 'a@example.com', name: 'a' });
    const { result } = await renderHook(() => useSession(), { wrapper });

    await act(async () => {
      emitSessionExpired();
    });
    expect(result.current.session.status).toBe('signedOut');
    // The late read still finds the token the expiry made stale.
    await act(async () => {
      read.resolve(true);
    });

    expect(result.current.session.status).toBe('signedOut');
  });
});

describe('SessionProvider refreshUser', () => {
  it.each([false, true])(
    'keeps only the latest profile load in the same session (older finishes first: %s)',
    async olderFinishesFirst => {
      const initial = { id: 'a', email: 'a@example.com', name: 'a' };
      const older = { ...initial, name: 'Older profile' };
      const newer = { ...initial, name: 'Newer profile' };
      const first = deferred<typeof initial>();
      const second = deferred<typeof initial>();
      setAuthAdapter({
        ...slowLogoutAdapter().adapter,
        fetchUser: jest
          .fn()
          .mockReturnValueOnce(first.promise)
          .mockReturnValueOnce(second.promise),
      });
      const { result } = await renderSession();
      await act(() => result.current.signIn({ username: 'a', password: 'p' }));
      let firstLoad!: Promise<void>;
      let secondLoad!: Promise<void>;
      await act(() => {
        firstLoad = result.current.refreshUser();
        secondLoad = result.current.refreshUser();
      });
      const finishFirst = () =>
        act(async () => {
          first.resolve(older);
          await firstLoad;
        });
      if (olderFinishesFirst) {
        await finishFirst();
        expect(result.current.session.user).toEqual(initial);
        expect(await authService.getCurrentUser()).toEqual(initial);
      }
      await act(async () => {
        second.resolve(newer);
        await secondLoad;
      });
      if (!olderFinishesFirst) await finishFirst();
      expect(result.current.session.user).toEqual(newer);
      expect(await authService.getCurrentUser()).toEqual(newer);
    }
  );

  it('does not apply an older refresh when its service result arrives late', async () => {
    setAuthAdapter(slowLogoutAdapter().adapter);
    const { result } = await renderSession();
    await act(() => result.current.signIn({ username: 'a', password: 'p' }));
    const older = deferred<{ id: string; email: string; name: string }>();
    const newer = { id: 'a', email: 'a@example.com', name: 'Newer profile' };
    jest
      .spyOn(authService, 'fetchProfile')
      .mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce(newer);
    let pending!: Promise<void>;
    await act(() => {
      pending = result.current.refreshUser();
    });
    await act(() => result.current.refreshUser());
    await act(async () => {
      older.resolve({ ...newer, name: 'Older profile' });
      await pending;
    });
    expect(result.current.session.user).toEqual(newer);
  });

  it.each(['a', 'b'])(
    'does not apply an old refresh after signing in as %s',
    async nextUser => {
      setAuthAdapter({ ...slowLogoutAdapter().adapter, logout: undefined });
      const { result } = await renderSession();
      await act(() => result.current.signIn({ username: 'a', password: 'p' }));
      const profile = deferred<{ id: string; email: string; name: string }>();
      jest
        .spyOn(authService, 'fetchProfile')
        .mockReturnValueOnce(profile.promise);
      let pending!: Promise<void>;
      await act(() => {
        pending = result.current.refreshUser();
      });
      await act(() => result.current.signOut());
      await act(() =>
        result.current.signIn({ username: nextUser, password: 'p' })
      );
      await act(async () => {
        profile.resolve({
          id: 'a',
          email: 'a@example.com',
          name: 'Old profile',
        });
        await pending;
      });

      expect(result.current.session).toMatchObject({
        status: 'signedIn',
        user: { id: nextUser, name: nextUser },
      });
      expect(secureStore.get(STORAGE_KEYS.AUTH_TOKEN)).toBe(
        `token-${nextUser}`
      );
    }
  );

  it('keeps the new session when an old cached profile finishes reading', async () => {
    setAuthAdapter({ ...slowLogoutAdapter().adapter, logout: undefined });
    const { result } = await renderSession();
    await act(() => result.current.signIn({ username: 'a', password: 'p' }));
    const reading = deferred<void>();
    const profile = deferred<string | null>();
    jest.mocked(AsyncStorage.getItem).mockImplementationOnce(key => {
      expect(key).toBe(STORAGE_KEYS.USER_DATA);
      reading.resolve();
      return profile.promise;
    });
    let pending!: Promise<void>;
    await act(() => {
      pending = result.current.refreshUser();
    });
    await reading.promise;
    await act(() => result.current.signOut());
    await act(() => result.current.signIn({ username: 'b', password: 'p' }));
    await act(async () => {
      profile.resolve(
        JSON.stringify({ id: 'a', email: 'a@example.com', name: 'a' })
      );
      await pending;
    });

    expect(result.current.session).toMatchObject({
      status: 'signedIn',
      user: { id: 'b' },
    });
    expect(await authService.getCurrentUser()).toMatchObject({ id: 'b' });
    expect(secureStore.get(STORAGE_KEYS.AUTH_TOKEN)).toBe('token-b');
  });

  it('does not sign back in a session that expired while the profile loaded', async () => {
    setAuthAdapter(slowLogoutAdapter().adapter);
    const { result } = await renderSession();
    await act(() => result.current.signIn({ username: 'a', password: 'p' }));
    const profile = deferred<{ id: string; email: string; name: string }>();
    jest.spyOn(authService, 'fetchProfile').mockReturnValue(profile.promise);

    let refresh!: Promise<void>;
    await act(() => {
      refresh = result.current.refreshUser();
    });
    await act(async () => {
      emitSessionExpired();
    });
    await act(async () => {
      profile.resolve({ id: 'a', email: 'a@example.com', name: 'a' });
      await refresh;
    });

    expect(result.current.session.status).toBe('signedOut');
  });
});

describe('SessionProvider after unmount', () => {
  // React ignores a state update on an unmounted component, so these guards
  // change nothing observable; the test checks that finishing the work after
  // unmount neither rejects nor logs.
  it('lets a pending sign-in and sign-out finish quietly', async () => {
    const error = jest.spyOn(logger, 'error');
    const { adapter, finishLogout } = slowLogoutAdapter();
    const login = deferred<Awaited<ReturnType<AuthAdapter['login']>>>();
    setAuthAdapter({ ...adapter, login: () => login.promise });
    const { result, unmount } = await renderSession();
    let signOut!: Promise<void>;
    let signIn!: Promise<void>;
    await act(() => {
      signOut = result.current.signOut();
      signIn = result.current.signIn({ username: 'a', password: 'p' });
    });

    await unmount();
    // The sign-out first: once the sign-in finishes, the sign-out is stale.
    finishLogout();
    await expect(signOut).resolves.toBeUndefined();
    login.resolve({
      token: 'token-a',
      user: { id: 'a', email: 'a@example.com', name: 'a' },
    });
    await expect(signIn).resolves.toBeUndefined();

    expect(error).not.toHaveBeenCalled();
  });
});

it('useSession throws outside a SessionProvider', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await expect(renderHook(() => useSession())).rejects.toThrow(
    'useSession must be used inside <SessionProvider>'
  );
});
