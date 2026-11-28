/**
 * HTTP client factory. Every axios instance in the app is created here so they
 * share one set of rules:
 *
 * - base URL and timeout come from validated config (shared/config/env.ts), read per
 *   request so importing a client never reads configuration;
 * - the auth token is attached only for trusted origins (see
 *   getTrustedTokenOrigins);
 * - every failure rejects with an ApiError (shared/http/apiError.ts);
 * - a 401 on a request that carried the stored token tries the optional
 *   token refresh once, then runs the unauthorized handler (default: clear
 *   the session and emit session-expired; see shared/session/session.ts). A
 *   401 for a token that is no longer the stored one is retried with the
 *   current token instead; a 401 on any other request, or on a request sent
 *   before the user signed out or in, is just an error;
 * - failures are logged through the logger without bodies, headers, or query
 *   strings, at the level from requestFailureLogLevel.
 */
import axios, {
  CanceledError,
  type AxiosError,
  type AxiosInstance,
  type InternalAxiosRequestConfig,
} from 'axios';
import { Platform } from 'react-native';
import { getConfig } from '@/shared/config/env';
import { logger } from '@/shared/lib/logger';
import { sanitizeUrl } from '@/shared/lib/sanitizeUrl';
import { toApiError, type ApiErrorCode } from './apiError';
import {
  getRefreshAttempt,
  getSessionGeneration,
  getSessionToken,
  getUnauthorizedHandler,
  refreshAccessToken,
} from '@/shared/session/session';

/**
 * The log level for a failed request. The server answered a 4xx or 5xx: the
 * caller gets the ApiError and shows it, so `info` keeps it visible in
 * development and preview without a LogBox toast over the screen. No answer
 * (network, timeout) or an unexpected error: `warn`. Canceled by the caller,
 * e.g. on unmount: `debug`.
 */
export function requestFailureLogLevel(
  code: ApiErrorCode
): 'debug' | 'info' | 'warn' {
  switch (code) {
    case 'client':
    case 'server':
    case 'unauthorized':
      return 'info';
    case 'canceled':
      return 'debug';
    default:
      return 'warn';
  }
}

export interface HttpClientOptions {
  /** Base URL, read from config when each request is made. */
  getBaseURL: () => string;
  /**
   * Attach the stored auth token to requests whose origin is trusted, and
   * handle 401s on those requests. Off for the auth client itself, where a
   * 401 means "wrong credentials", not "session expired".
   */
  authenticated?: boolean;
  /**
   * With `authenticated`: on a 401 for the stored token, refresh it and then
   * run the unauthorized handler (the default). Off for the client handed to
   * the refresh itself: a 401 there just fails, so the refresh fails instead
   * of waiting for itself.
   */
  handleUnauthorized?: boolean;
  /** Passed to axios; React Native defaults it to true (stores cookies). */
  withCredentials?: boolean;
}

/** No backslash, whitespace, or control character (code points 0–32, 127). */
function isPlainAuthority(authority: string): boolean {
  for (const char of authority) {
    const code = char.charCodeAt(0);
    if (char === '\\' || code <= 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * Returns the normalized origin (`scheme://host[:port]`, lowercase, default
 * ports dropped) of an absolute URL, or null if the URL is not absolute.
 * Expo installs a URL runtime that canonicalizes IDN hostnames, IPv6, and
 * ports; web uses the browser's URL implementation.
 *
 * Fails closed: a URL whose authority contains a backslash, whitespace, or a
 * control character returns null, because browsers and Android's OkHttp
 * read those differently (`https://evil\\@auth.example.com` goes to `evil`),
 * so it can't be trusted with the token.
 */
export function getOrigin(url: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i.exec(url);
  const [, rawScheme, authority] = match ?? [];
  if (!rawScheme || !authority || !isPlainAuthority(authority)) {
    return null;
  }
  try {
    const origin = new URL(url).origin;
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

/**
 * Origins that may receive the bearer token. The token is issued by the auth
 * backend, so by default only its origin (EXPO_PUBLIC_AUTH_API_URL) is
 * trusted; add other first-party hosts, such as an API on a separate domain,
 * to EXPO_PUBLIC_API_TRUSTED_ORIGINS (comma-separated). Requests to any other
 * origin, including absolute URLs, are sent without the Authorization header.
 */
export function getTrustedTokenOrigins(): ReadonlySet<string> {
  const { authApiUrl, apiTrustedOrigins } = getConfig();
  return new Set(
    [authApiUrl, ...apiTrustedOrigins]
      .map(getOrigin)
      .filter((origin): origin is string => origin !== null)
  );
}

type RetriableConfig = InternalAxiosRequestConfig & {
  /** The stored token this client attached, if any. */
  _sentToken?: string;
  /** The token to attach on a retry instead of the stored one. */
  _retryToken?: string;
  /** The token the refresh returned for this request's retry. */
  _refreshedToken?: string;
  /** The latest refresh attempt when this retry was scheduled. */
  _refreshAttempt?: number;
  /** Set after one retry, so a second 401 is not retried. */
  _retried?: boolean;
  /** The session generation when the request was first sent. */
  _generation?: number;
};

/**
 * A URL's path segments: no query or fragment, percent-decoded within each
 * segment, `.` and `..` resolved. iOS reports the response's URL
 * serialized (`/users/José` as `/users/Jos%C3%A9`, `\` as `%5C`), so both
 * sides are compared in this form. A redirect that changes only the query
 * isn't seen; authenticated endpoints shouldn't redirect at all.
 */
function pathSegmentsOf(url: string): string[] {
  const raw = url
    .split(/[?#]/)[0]!
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '');
  const segments: string[] = [];
  for (const segment of raw.split('/').slice(1)) {
    if (segment === '..') segments.pop();
    else if (segment !== '.') {
      try {
        segments.push(decodeURIComponent(segment));
      } catch {
        segments.push(segment);
      }
    }
  }
  // Keep encoded slashes inside their segment: /a%2Fb and /a/b are
  // different paths. Both an absent path and / identify the root.
  return segments.length ? segments : [''];
}

/**
 * Whether a request followed a redirect that dropped the Authorization
 * header, so its 401 says nothing about the token. Every platform drops it
 * when a redirect changes origin. iOS also drops it on a same-origin
 * redirect, so there the path is compared too (Android and the web keep it,
 * and their same-origin 401s count).
 */
function followedRedirect(error: AxiosError, requested: string): boolean {
  const final = (error.request as { responseURL?: unknown } | undefined)
    ?.responseURL;
  if (typeof final !== 'string' || !final) return false;
  const [from, to] = [getOrigin(requested), getOrigin(final)];
  if (!from || !to) return false;
  if (from !== to) return true;
  if (Platform.OS !== 'ios') return false;
  const fromPath = pathSegmentsOf(requested);
  const toPath = pathSegmentsOf(final);
  return (
    fromPath.length !== toPath.length ||
    fromPath.some((segment, index) => segment !== toPath[index])
  );
}

/** `METHOD path` for logs, without URL credentials, query, or fragment. */
function describe(config: InternalAxiosRequestConfig | undefined): string {
  if (!config) return 'request';
  const path = sanitizeUrl(config.url ?? '');
  return `${(config.method ?? 'get').toUpperCase()} ${path}`;
}

export function createHttpClient(options: HttpClientOptions): AxiosInstance {
  const client = axios.create({
    headers: { 'Content-Type': 'application/json' },
    withCredentials: options.withCredentials,
  });

  client.interceptors.request.use(async config => {
    config.baseURL ??= options.getBaseURL();
    // The JSON default would make axios serialize a FormData body as JSON.
    // React Native sends multipart with this type and adds the boundary;
    // on the web, axios drops it so the browser sets it with the boundary.
    if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
      config.headers.setContentType('multipart/form-data');
    }
    // axios's default timeout is 0 (none); 0 here means "not set by caller".
    config.timeout ||= getConfig().apiTimeoutMs;

    const retriable = config as RetriableConfig;
    // A retry reuses the first attempt's headers: drop the token it carried,
    // so a retry without one doesn't send the old one.
    if (retriable._sentToken) delete config.headers.Authorization;
    retriable._sentToken = undefined;
    if (!options.authenticated) {
      return config;
    }
    const origin = getOrigin(client.getUri(config));
    if (!origin || !getTrustedTokenOrigins().has(origin)) {
      return config;
    }
    // Before the token is read: if the session changes during the read,
    // the request belongs to the session it started in, not the next one.
    const generation = getSessionGeneration();
    const token = retriable._retryToken ?? (await getSessionToken());
    retriable._retryToken = undefined;
    if (!retriable._retried) {
      retriable._generation = generation;
    }
    if (retriable._generation !== getSessionGeneration()) {
      // The session this request belongs to ended before it was sent
      // (signed out, or in as someone else): don't send it for the new one.
      throw new CanceledError('The session changed; the request was not sent');
    }
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
      retriable._sentToken = token;
    }
    return config;
  });

  const fail = (error: unknown, config?: InternalAxiosRequestConfig) => {
    const apiError = toApiError(error);
    logger[requestFailureLogLevel(apiError.code)](
      `API ${describe(config)} failed: ${apiError.code}${
        apiError.status ? ` (${apiError.status})` : ''
      }`
    );
    return Promise.reject(apiError);
  };

  const retry = (
    config: RetriableConfig,
    attempt: number,
    refreshedToken?: string
  ) => {
    // Both a refresh result and a token adopted from another request need
    // ownership metadata. Adopted tokens are re-read before sending.
    config._retried = true;
    config._refreshAttempt = attempt;
    config._retryToken = refreshedToken;
    config._refreshedToken = refreshedToken;
    return client.request(config);
  };

  client.interceptors.response.use(undefined, async (error: AxiosError) => {
    const config = error.config as RetriableConfig | undefined;
    const sentToken = config?._sentToken;
    if (
      !config ||
      !sentToken ||
      error.response?.status !== 401 ||
      options.handleUnauthorized === false
    ) {
      return fail(error, config);
    }
    // Sent in a session that has ended since: the 401 says nothing about the
    // current one, and the request must not run on its behalf.
    const sameSession = () => config._generation === getSessionGeneration();
    if (!sameSession()) return fail(error, config);
    if (followedRedirect(error, client.getUri(config))) {
      logger.warn(
        `API ${describe(config)} got a 401 after a redirect that drops the token; the session is kept`,
        { status: 401 }
      );
      return fail(error, config);
    }

    // Only the current token can be refreshed or ended. If the stored token
    // changed meanwhile (another request refreshed it), retry with it; if
    // it's gone, there is no session to end.
    let current: string | null;
    try {
      current = await getSessionToken();
    } catch (readError) {
      // Such as the Keychain while the device is locked: without the stored
      // token nothing can be decided, so keep the session and fail the request.
      logger.warn('Reading the token after a 401 failed', {
        error: toApiError(readError).message,
      });
      return fail(error, config);
    }
    // A retry may use a token that could not be persisted. Its 401 can end
    // the session only until a newer refresh starts, not for every later
    // token in this session.
    if (config._retried && config._refreshAttempt !== getRefreshAttempt()) {
      return fail(error, config);
    }
    const currentSession =
      current === sentToken || sentToken === config._refreshedToken;
    if (!currentSession) {
      if (current && !config._retried && sameSession()) {
        return retry(config, getRefreshAttempt());
      }
      return fail(error, config);
    }

    if (!config._retried) {
      let newToken: string | null;
      let attempt: number;
      try {
        const refreshing = refreshAccessToken();
        // Capture synchronously: joining the in-flight refresh shares its
        // attempt, while a later refresh must supersede this retry.
        attempt = getRefreshAttempt();
        newToken = await refreshing;
      } catch (refreshError) {
        // Offline, timed out, or the server failed: the session may still be
        // valid, so keep it and report this request as failed.
        return fail(refreshError, config);
      }
      if (newToken) {
        return retry(config, attempt, newToken);
      }
    }
    // The refresh found the session ended meanwhile: nothing left to end.
    if (!sameSession()) return fail(error, config);
    try {
      await getUnauthorizedHandler()();
    } catch (handlerError) {
      // The request still fails with its ApiError.
      logger.error('The unauthorized handler failed', handlerError);
    }
    return fail(error, config);
  });

  return client;
}
