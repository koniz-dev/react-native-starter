# Environment Variables

The app reads all configuration from `EXPO_PUBLIC_*` variables through one
module, [`shared/config/env.ts`](../shared/config/env.ts). It validates them with a zod schema
when the app starts and shows a **Configuration error** screen naming each
missing or invalid variable, instead of silently falling back to a default.

## Quick start

```bash
cp .env.example .env
npm start
```

Then set your backend URLs in `.env`. While a required URL is missing, the app
starts on the configuration error screen.

<!-- @demo remove-block-start -->

With the demo, `.env.example` turns on the public demo backends
(JSONPlaceholder for the API, DummyJSON for sign-in), so the app runs without
any accounts. Without a `.env` (or with `EXPO_PUBLIC_USE_DEMO_BACKENDS` unset),
the app starts on the configuration error screen.

`EXPO_PUBLIC_USE_DEMO_BACKENDS` (`true` or `false`, default `false`): `true`
fills a missing `EXPO_PUBLIC_API_URL` or `EXPO_PUBLIC_AUTH_API_URL` with the
public demo backends. Leave it unset or `false` in real builds so a missing
URL fails loudly. `npm run remove-demo` removes the switch.

<!-- @demo remove-block-end -->

## Variables

| Variable                          | Required | Default                                                      | Purpose                                                                                                                                                                                   |
| --------------------------------- | -------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EXPO_PUBLIC_API_URL`             | Yes      | none                                                         | Base URL of your API (`shared/http/api.ts`). It may include a path prefix, e.g. `https://example.com/api/v1` ([details](connect-your-backend.md#1-point-the-app-at-your-servers)).        |
| `EXPO_PUBLIC_AUTH_API_URL`        | Yes      | none                                                         | Base URL of your auth backend (`shared/session/authService.ts`), optionally with a path prefix. Its origin is the only one that receives the auth token by default.                       |
| `EXPO_PUBLIC_API_TRUSTED_ORIGINS` | No       | none                                                         | Comma-separated extra origins allowed to receive the auth token, e.g. an API on a separate first-party host. See [API and Storage](api-and-storage.md#which-hosts-receive-the-token).     |
| `EXPO_PUBLIC_API_TIMEOUT_MS`      | No       | `15000`                                                      | Request timeout for every HTTP client, in milliseconds (1000–120000).                                                                                                                     |
| `EXPO_PUBLIC_LOG_LEVEL`           | No       | `debug` (development), `info` (preview), `warn` (production) | Minimum level the logger writes to the console: `debug`, `info`, `warn`, `error`, or `silent`. Errors reach the error reporter at every level; see [Error reporting](error-reporting.md). |
| `EXPO_PUBLIC_APP_ENV`             | No       | `development` in dev builds, else `production`               | `development`, `preview`, or `production`. Outside `development`, every URL must use `https`.                                                                                             |

Validation rules:

- URLs must be absolute `http(s)` URLs with a host, and contain no
  whitespace, backslash, or control character (the HTTP client could not
  read the origin of such a URL, so it would never send the token to it).
- An explicit port must contain decimal digits only and be from 0 to 65535;
  an empty port is rejected. IPv6 hosts use brackets, for example
  `https://[2001:db8::1]:8443`. These rules also apply to trusted origins.
- Hostnames must also pass the URL runtime used by the HTTP client: invalid
  IPv4 or IPv6 addresses and malformed percent escapes are rejected at
  startup. Unicode IDN hostnames and their punycode spelling are supported.
- Every value is trimmed, and an empty value (`KEY=`) counts as unset.
- Outside `development`, `http://` URLs and trusted origins are rejected.
  This includes `npx expo export`: an export is not a development build, so
  `EXPO_PUBLIC_APP_ENV` defaults to `production`. With `http://localhost`
  URLs in `.env`, the export command succeeds, but the exported site opens on
  the configuration error screen. Use `https` URLs for an export. To try an
  export against a local `http` backend, run it with
  `EXPO_PUBLIC_APP_ENV=development`, and don't deploy that build.
- `EXPO_PUBLIC_APP_ENV` and `EXPO_PUBLIC_LOG_LEVEL` accept only the values
  listed above.

## Reading configuration in code

Never read `process.env` directly; ESLint (`no-restricted-properties`) rejects it
outside `shared/config/env.ts`. Use the validated values:

```ts
import { getConfig } from '@/shared/config/env';

export function describeBackends(): string {
  const { apiUrl, authApiUrl, appEnv } = getConfig();
  return `${appEnv}: ${apiUrl}, ${authApiUrl}`;
}
```

Call `getConfig()` when you need a value (inside a function or request
interceptor), not at module top level. Expo Router imports every route module
at startup, so reading configuration during import would throw before the
configuration error screen can render.

To add a variable:

1. Add it to `readRawEnv()` by its full name (`process.env.EXPO_PUBLIC_MY_VAR`).
   Expo only inlines references written out in full, so
   `process.env[name]` doesn't work.
2. Add it to the zod schema and to `AppConfig` in `shared/config/env.ts`.
3. Add it to `.env.example` and to the table above, and add a test in
   `__tests__/shared/config/env.test.ts`.

## Files and precedence

Expo CLI loads `.env` files when it starts the bundler. Files listed first take
precedence:

1. `.env.$NODE_ENV.local`
2. `.env.local` (not loaded when `NODE_ENV` is `test`)
3. `.env.$NODE_ENV`
4. `.env`

`NODE_ENV` is `development` for `npx expo start` and `production` for
`npx expo export` and release builds. The repository's `.gitignore` keeps `.env`
and `.env*.local` out of git; `.env.example` is the committed template. Restart
the bundler with `npx expo start --clear` after changing variables.

For builds made with EAS Build, set the same variables in the build profile's
`env` (in `eas.json`) or with `eas env:create`; they are read at build time.

An over-the-air update is bundled again, and `eas update` doesn't read a build
profile's `env`. With `--environment <name>` it uses that EAS environment's
variables and ignores `.env`; without the flag it bundles the JavaScript with
your local `.env` (choosing an environment when it asks doesn't load that
environment's variables). If you ship updates, keep every `EXPO_PUBLIC_*` value and
`APP_VARIANT` in EAS environment variables (`eas env:create`) and always
publish with `--environment`, or users who download an update get its missing
or local values (the configuration error screen, or the backends your `.env`
names).

## Security

`EXPO_PUBLIC_*` values are compiled into the JavaScript bundle and can be read
by anyone who has the app. Put only public configuration here (URLs, feature
switches). Keep secrets such as API keys with write access on your server, and
store user tokens through the token store (`shared/session/tokenStore.ts`), never in
environment variables.

## Testing

`jest.setup.env.js` sets `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_AUTH_API_URL`
to placeholder URLs before each test file, so the config is valid in every
test, and `EXPO_PUBLIC_LOG_LEVEL` to `warn`, so only warnings and errors
reach the test output. Validation tests call `parseEnv(raw, isDevBuild)` directly with
explicit values.

## References

- [Expo: environment variables](https://docs.expo.dev/guides/environment-variables/)
- [EAS: environment variables](https://docs.expo.dev/eas/environment-variables/)
