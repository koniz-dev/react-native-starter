# API and Storage

Reference for the HTTP and storage layer in `shared/`. For the steps to point
the app at your servers, see [Connect Your Backend](connect-your-backend.md).

## HTTP clients

Every client is created with `createHttpClient()` from
[`shared/http/httpClient.ts`](../shared/http/httpClient.ts):

- `api` in `shared/http/api.ts`: base URL `EXPO_PUBLIC_API_URL`, sends the
  token, handles 401s;
- `authClients.public` and `authClients.authenticated` in
  `shared/session/authService.ts`: base URL `EXPO_PUBLIC_AUTH_API_URL`, given
  to the AuthAdapter.

The factory gives every client the same behavior:

- base URL and timeout from validated config (`EXPO_PUBLIC_API_TIMEOUT_MS`,
  default 15 s), read per request;
- the token attached only for [trusted origins](#which-hosts-receive-the-token);
- every failure rejected as an [`ApiError`](#errors);
- [401 handling](#expired-sessions-401) with an optional refresh;
- a plain object body sent as JSON, and a `FormData` body as
  `multipart/form-data` ([uploads](#uploading-files));
- failures logged as method, path, code, and status, without headers or
  bodies, at a level that depends on the code
  ([Failed requests](error-reporting.md#failed-requests)).

A client for another backend:

```ts
import { createHttpClient } from '@/shared/http/httpClient';
import { getConfig } from '@/shared/config/env';

export const paymentsApi = createHttpClient({
  getBaseURL: () => getConfig().apiUrl, // or a new validated variable
  authenticated: true, // attach the token (trusted origins only), handle 401s
});
```

### Uploading files

Post a `FormData`; the client sends it as `multipart/form-data` (React
Native and the browser add the boundary). On iOS and Android a file part
is an object with the file's `uri`, `name`, and `type`. Take the name and
type from what picked the file: an iOS photo is often HEIC
(`image/heic`), not JPEG.

```ts
import { api } from '@/shared/http/api';

/** What an image picker returns, e.g. an expo-image-picker asset. */
interface PickedFile {
  uri: string;
  fileName?: string | null;
  mimeType?: string;
}

export async function uploadAvatar(file: PickedFile): Promise<void> {
  const form = new FormData();
  // React Native reads the file at `uri`; the cast is for the DOM typings.
  form.append('avatar', {
    uri: file.uri,
    name: file.fileName ?? 'upload',
    type: file.mimeType ?? 'application/octet-stream',
  } as unknown as Blob);
  await api.post('/me/avatar', form);
}
```

On the web, append a `Blob` or `File` instead. Large uploads may need a
longer `timeout` for that request.

## Errors

Every client rejects with `ApiError` (`shared/http/apiError.ts`), an `Error`
subclass. Its `message` is for developers and logs: it can be axios's text
("Request failed with status code 404"), a developer error, or a server's
5xx body. To show an
error, use `errorMessage(error)` (`shared/http/errorMessage.ts`): the
server's own `message` (or `error`) field for a 4xx, so a failed login shows
"Invalid credentials", and translated text (`errors.*` in
`shared/i18n/en.ts`) for everything else.

| `code`         | When                                                      |
| -------------- | --------------------------------------------------------- |
| `network`      | No response: offline, DNS failure, connection refused     |
| `timeout`      | No answer within `EXPO_PUBLIC_API_TIMEOUT_MS` (see below) |
| `unauthorized` | HTTP 401                                                  |
| `client`       | Any other HTTP 4xx                                        |
| `server`       | HTTP 5xx                                                  |
| `canceled`     | The caller aborted the request (`AbortController`)        |
| `unknown`      | Anything else                                             |

The timeout means what each platform's networking means by it: the whole
request on Android and the web, but time without any data on iOS, so a
response that keeps trickling in doesn't time out there.

```ts
import { api } from '@/shared/http/api';
import { toApiError } from '@/shared/http/apiError';

export async function loadProfile(): Promise<string> {
  try {
    const { data } = await api.get<{ name: string }>('/me');
    return data.name;
  } catch (error) {
    const apiError = toApiError(error); // already an ApiError for HTTP calls
    if (apiError.code === 'network') return 'Offline';
    throw apiError; // apiError.status and apiError.data are set if there was a response
  }
}
```

`toApiError(unknown)` turns anything (axios errors, plain `Error`s, other
values) into an `ApiError`.

## Which hosts receive the token

The token is issued by the auth backend, so the HTTP client attaches it only
when a request's resolved origin (`scheme://host[:port]`, case-insensitive,
default ports ignored) is trusted:

- the origin of `EXPO_PUBLIC_AUTH_API_URL`;
- the origins in `EXPO_PUBLIC_API_TRUSTED_ORIGINS` (comma-separated), for
  example your API on a separate first-party domain.

Unicode IDN hostnames and their punycode spelling identify the same origin.
The comparison uses the canonical hostname, scheme, and port: another IDN,
subdomain, scheme, or port is a different origin, including after a redirect.

Requests to any other origin, including absolute URLs passed to `api`, go out
without the `Authorization` header. A URL whose host part contains a
backslash, whitespace, or a control character is never trusted, because
browsers and Android read such URLs differently from the check. If you call
another API through `api` with its own `Authorization` header, its 401s
don't touch the session. `getTrustedTokenOrigins()` returns the set.

<!-- @demo remove-block-start -->

In the demo, JSONPlaceholder (`EXPO_PUBLIC_API_URL`) is a different third
party from DummyJSON, so it never receives the DummyJSON token.

<!-- @demo remove-block-end -->

## Cookies from the auth server

React Native's `XMLHttpRequest` defaults `withCredentials` to `true`, so the
native cookie store would keep any cookies a login response sets (some
backends set the tokens as cookies as well as in the body), leaving a second
copy of the token that logout doesn't clear. The auth clients are therefore created with
`withCredentials: false`: they neither store nor send cookies. If your
backend authenticates with cookie sessions instead of bearer tokens, this is
the setting to revisit.

## Expired sessions (401)

Any 401 on a request that carried the stored token means "this token is no
longer accepted", so have your backend answer other rejections (such as a
wrong current password on a change-password endpoint) with 400, 403, or 422.
When a request that carried the stored token gets a 401:

1. If the user signed out (or out and in again) while the request was in
   flight, the request just fails: it is not retried with the next session's
   token, and nothing is refreshed or cleared. If another request refreshed
   the stored token meanwhile, the request is retried once with the current
   token.
2. If a refresh handler is registered (an AuthAdapter's `refresh`), it runs
   once; concurrent 401s share one refresh. With a new token, the request is
   retried once. If the refresh fails offline, times out, or gets a 5xx, the
   session is kept and the request rejects with that error.
3. Otherwise, or if the refresh returns null or is rejected, or the retry
   gets another 401, the unauthorized handler runs. The default clears the
   stored token and profile and emits session-expired; `SessionProvider`
   listens, so the route guards send the user to Home, signed out.
4. The request still rejects with an `ApiError` with `code: 'unauthorized'`.

A retry's late 401 never ends a session after a newer refresh attempt has
started. It fails without another retry, keeping the token and profile even
if saving a refreshed token to the Keychain failed. This applies both to a
retry using its own refresh result and to one adopting a token refreshed by
another request.

A 401 on the auth backend's `public` client (a wrong password), on a request
sent without the stored token, or on a request to an untrusted origin does
not touch the session.

Neither does a 401 for a request that a redirect stripped of its token.
Every platform drops the `Authorization` header when a redirect goes to
another origin, and iOS also drops it on a same-origin redirect (Android and
the web keep it there, so such a 401 is handled like any other). The request
fails, and `API <method> <path> got a 401 after a redirect that drops the token` is logged
as a warning. Either way, authenticated endpoints should not redirect:
request the final URL (for example with its trailing slash).

On iOS, path comparison keeps segment boundaries: `/items/a%2Fb` and
`/items/a/b` identify different paths, while `%2f` and `%2F` within the same
segment are equivalent spellings.

A refresh or a profile load (`fetchProfile`) that finishes after the user
signed out is discarded. Authenticated requests check the session after
reading the token, including on the first attempt: if the session changed,
the request is canceled (`code: 'canceled'`) before it reaches the network.
Session writes are serialized, so an in-flight refresh write finishes before
logout clears it or a new sign-in stores its own token and profile.

Within the same session, starting another profile load supersedes the earlier
one: an older result cannot replace the newer profile in storage or the UI,
even if it was waiting in the storage queue. A superseded load returns null.

Both `AuthAdapter.refresh` and a custom `setRefreshTokenHandler` callback
return the new access token without storing it. The session core owns that
write: it checks the session generation and uses the same storage queue as
sign-in and logout. If a custom handler previously called
`getTokenStore().set()`, remove that call and only return the token. Writing
directly to the underlying store bypasses these ownership checks.

An `ApiError` never holds the request's headers or body: its `cause` is a
summary (method, URL without credentials, query, or fragment, axios's error code), so
logging or reporting it can't leak the token or a password. Request-failure
log lines also leave out URL credentials, query, and fragment.

To react differently, replace the unauthorized handler, and subscribe
anywhere to session expiry:

```ts
import {
  clearStoredSession,
  emitSessionExpired,
  onSessionExpired,
  setUnauthorizedHandler,
} from '@/shared/session/session';
import { logger } from '@/shared/lib/logger';

setUnauthorizedHandler(async () => {
  logger.warn('Session expired');
  await clearStoredSession(); // what the default does
  emitSessionExpired();
});

const unsubscribe = onSessionExpired(() => {
  // e.g. show a "please sign in again" message
});
unsubscribe();
```

## Token store

The token goes through a `TokenStore` (`shared/session/tokenStore.ts`),
picked by platform:

| Platform      | Token store                                        | After restart / reload |
| ------------- | -------------------------------------------------- | ---------------------- |
| iOS / Android | iOS Keychain / Android Keystore (Expo SecureStore) | Still signed in        |
| Web           | Memory only (`createMemoryTokenStore()`)           | Signed out             |

If reading the stored session fails at launch (secure storage or
AsyncStorage throws), the app starts signed out and logs `Restoring the
session failed` with `logger.error`, so it is reported. The stored session
is kept, and the next launch tries again.

Logout and session expiry block token use in memory before clearing storage.
They first save a `session_invalidated` marker in AsyncStorage, then attempt
both token and profile deletion. If deletion fails, the marker prevents
restoring the old token on the next launch, which retries cleanup. Successful
cleanup or a new sign-in removes the marker. If both saving the marker and
deleting the token fail, the running app still blocks it, but cannot persist
that decision across a restart; the storage failure is reported.

App code that needs a usable access token calls `getSessionToken()` from
`shared/session/session.ts`, as the HTTP clients do. `getTokenStore()` exposes
the underlying storage for adapters; reading it directly bypasses session
invalidation.

On iOS the Keychain items use Expo SecureStore's default accessibility
(`WHEN_UNLOCKED`): readable while the device is unlocked, and included in
encrypted backups, so a restored or transferred device stays signed in. To
keep tokens on this device only, pass `keychainAccessible:
SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY` in `shared/storage/secureStorage.ts`.
It applies to items created after the change: a token already stored keeps
its accessibility until it is deleted, at the user's next sign-out.

### After a reinstall

iOS keeps Keychain items when an app is deleted, but deletes its AsyncStorage.
Without a check, a reinstalled app would start with the previous install's
token and no stored user, and show a signed-in session the user never
started. So on the first launch after an install, before the session is
restored, `clearSessionFromPreviousInstall()` (`shared/session/session.ts`)
looks for an install marker (`STORAGE_KEYS.INSTALL_MARKER`) in AsyncStorage.
If there is no marker and no stored user, it deletes the stored token. Then
it writes the marker, and later launches restore the session as usual. An app
updated from a version without the marker still has its stored user, so it
stays signed in. On Android, the Keystore data goes with the app, so the
check only matters on iOS.

The check clears only the access token and the stored user. Anything your
adapter keeps in secure storage, such as a refresh token, also survives a
reinstall on iOS. It isn't used, because `refresh` runs only after a request
with a token gets a 401, and the next `login` overwrites it. To delete it
anyway, clear it at the start of `login`.

### Why the token is not persisted on web

A browser has no storage that the page's scripts can read but injected
scripts cannot: anything in `localStorage`, `sessionStorage`, IndexedDB, or a
non-httpOnly cookie can be read by an XSS payload. Keeping the token in
memory limits it to the open page, at the cost of signing the user out on
reload. On that reload the stored profile (in `localStorage`) is cleared too.

For sessions that survive a reload on web, have your backend set an
httpOnly, `Secure`, `SameSite` cookie, send requests with
`withCredentials: true` to that origin, and register a store that reflects
the cookie session instead of holding a token:

```ts
import { setTokenStore, type TokenStore } from '@/shared/session/tokenStore';

// Placeholders for your own code:
declare function hasCookieSession(): Promise<boolean>;
declare function callLogoutEndpoint(): Promise<void>;

const cookieSessionStore: TokenStore = {
  persistent: true,
  get: async () => ((await hasCookieSession()) ? 'cookie-session' : null),
  set: async () => {}, // the server sets the cookie
  clear: async () => {
    // Also runs at every signed-out launch: end only a session that exists.
    if (await hasCookieSession()) await callLogoutEndpoint();
  },
};
setTokenStore(cookieSessionStore);
```

This is a sketch, not a drop-in; the rest of the token flow assumes a bearer
token, so also:

- have your adapter's `login` return a placeholder token (any non-empty
  string, such as `'cookie-session'`): the session service rejects a login
  without one;
- stop the `authenticated` clients from sending `Authorization: Bearer
cookie-session` (your backend can also ignore it);
- send the cookie: the auth clients set `withCredentials: false`
  (`shared/session/authService.ts`), so pass `withCredentials: true` on the
  requests that need it.

## Storage

`shared/storage/storage.ts` wraps AsyncStorage (`localStorage` on web) with
JSON serialization. It is for non-secret data; the token never goes here.

```ts
import {
  getItem,
  hasItem,
  removeItem,
  setItem,
  STORAGE_KEYS,
} from '@/shared/storage/storage';

interface Settings {
  notifications: boolean;
}

export async function example() {
  await setItem<Settings>('settings', { notifications: true }); // logs and rethrows on failure
  const settings = await getItem<Settings>('settings'); // null if missing, malformed, or on failure
  const saved = await hasItem('settings'); // rejects on failure: never "missing" by mistake
  await removeItem('settings');
  return { settings, saved, userKey: STORAGE_KEYS.USER_DATA };
}
```

Use `hasItem` when "not stored" leads to an action that a failed read must
not trigger; the session's first-launch check uses it, so a storage error at
launch never deletes the token. The stored profile is checked with zod when
it is read; one that isn't a valid profile is not used.

`STORAGE_KEYS` holds the keys the foundation uses (`AUTH_TOKEN`,
`USER_DATA`, `INSTALL_MARKER`); keep your own keys in your feature. For secrets use
`shared/storage/secureStorage.ts` (Expo SecureStore; unavailable on web). For
a token that must also work on web, such as a refresh token, use a store from
`shared/session/tokenStore.ts` instead (secure storage on native, memory on
web); see
[Connect Your Backend](connect-your-backend.md#refresh-tokens).
For larger or relational data, see
[Expo: store data](https://docs.expo.dev/develop/user-interface/store-data/)
(SQLite, MMKV).

## Loading data in screens

`useFetch(fetchFn, deps)` (`shared/lib/useFetch.ts`) loads data for a screen
and returns `{ data, loading, error, refetch }`:

- `fetchFn` receives an `AbortSignal`; pass it to the request. The request
  is aborted when `deps` change, on `refetch`, and on unmount, and only the
  latest request updates state, so an outdated response never overwrites a
  newer one.
- `error` is an `ApiError` (`code`, `status`, `message`), or `null`.
- `data` stays while `refetch()` reloads (`loading` is true, so a screen can
  keep showing it), and goes back to `null` when `deps` change: it belonged
  to the old ones. A request that fails also sets it to `null`, with
  `error` set.
- `deps` works like a hook's dependency list; the latest `fetchFn` is always
  used, so an inline function is fine.

```tsx
import { Text } from 'react-native-paper';
import { api } from '@/shared/http/api';
import { errorMessage } from '@/shared/http/errorMessage';
import { useFetch } from '@/shared/lib/useFetch';
import { LoadingScreen } from '@/shared/ui/LoadingScreen';

export function UserName({ userId }: { userId: number }) {
  const { data, loading, error } = useFetch(
    async signal =>
      (await api.get<{ name: string }>(`/users/${userId}`, { signal })).data,
    [userId]
  );
  if (loading && !data) return <LoadingScreen />;
  if (error) return <Text>{errorMessage(error)}</Text>;
  return <Text>{data?.name}</Text>;
}
```

A real screen also announces the error and logs one whose `code` is
`unknown`, as the worked example in Connect Your Backend does.

`LoadingScreen` (`shared/ui/LoadingScreen.tsx`) is a centered progress
indicator with an optional message. A whole list screen, with loading, an
error with Try again, and the list, is in
[Connect Your Backend](connect-your-backend.md#3-add-endpoints-for-a-feature),
and its test in [Testing](testing.md#network).

### When to use a data library instead

Keep `useFetch` while each screen loads its own data once and a refetch
button is enough. Adopt [TanStack Query](https://tanstack.com/query/latest)
or [SWR](https://swr.vercel.app/) when you need any of:

- a cache shared between screens (the same data shown in two places, instant
  back navigation);
- background refetching (on focus, on reconnect, on an interval) or
  pagination and infinite lists;
- mutations with cache updates or optimistic UI;
- request deduplication and retries.

<!-- @recipes remove-block-start -->

To migrate gradually, keep the `useFetch` result shape and swap the
implementation, so screens don't change. The mapping below keeps
`useFetch`'s behavior: no automatic retries, and `loading` (with the error
cleared) while a retry after an error runs. Besides the cache itself (a query
key that is already cached shows its data at once), two things differ: a refetch of
data that loaded keeps `loading` false (the data stays on screen), and a
failed refetch keeps the previous data next to the error. With TanStack Query (install it and
wrap the app in a `QueryClientProvider` inside `SessionProvider`):

<!-- docs-check: requires @tanstack/react-query -->

```ts
// shared/lib/useQueryFetch.ts
import { useQuery } from '@tanstack/react-query';
import { toApiError } from '@/shared/http/apiError';
import type { UseFetchResult } from '@/shared/lib/useFetch';

export function useQueryFetch<T>(
  queryKey: readonly unknown[],
  fetchFn: (signal: AbortSignal) => Promise<T>
): UseFetchResult<T> {
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchFn(signal),
    retry: false,
  });
  const retrying = query.isError && query.isFetching;
  return {
    data: query.data ?? null,
    loading: query.isPending || retrying,
    error: query.error && !retrying ? toApiError(query.error) : null,
    refetch: async () => {
      await query.refetch();
    },
  };
}
```

Then `useFetch(fetchFn, [userId])` becomes
`useQueryFetch(['user', userId], fetchFn)`. Clear the query cache on sign-out
(`queryClient.clear()`) the way the
[state-management recipes](recipes/state-management.md) reset their stores.

<!-- @recipes remove-block-end -->
