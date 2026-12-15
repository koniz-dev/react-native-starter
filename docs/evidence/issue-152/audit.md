# Issue 152: audit evidence (commit f57d955)

## npm run audit:check
```
npm audit --omit=dev: 0 advisories (records: 0 critical, 0 high, 0 moderate, 0 low).
No unreviewed high or critical advisories.
```

## Resolved versions (npm ls)
```
   4 cross-spawn@7.1.2
   4 minimatch@11.0.13
   4 minimatch@3.1.5
   1 terser@5.51.4
   4 ws@7.5.15
   3 ws@8.23.2
```

## Lockfile diff (resolved tarballs, - before / + after)
```
+      "https://registry.npmjs.org/cross-spawn/-/cross-spawn-7.1.2.tgz",
+      "https://registry.npmjs.org/minimatch/-/minimatch-11.0.13.tgz",
+      "https://registry.npmjs.org/terser/-/terser-5.51.4.tgz",
+      "https://registry.npmjs.org/ws/-/ws-7.5.15.tgz",
+      "https://registry.npmjs.org/ws/-/ws-8.23.2.tgz",
-      "https://registry.npmjs.org/cross-spawn/-/cross-spawn-7.0.6.tgz",
-      "https://registry.npmjs.org/minimatch/-/minimatch-11.0.9.tgz",
-      "https://registry.npmjs.org/terser/-/terser-5.51.2.tgz",
-      "https://registry.npmjs.org/ws/-/ws-7.5.13.tgz",
-      "https://registry.npmjs.org/ws/-/ws-8.22.0.tgz",
```

## Gates
lint, type-check, test:ci (53 suites, 865 tests passed), format:check, doctor (20/20): all passed on this lockfile.

## CI on f57d955
- CI run 49580928721: success
- Audit run 49580928726: success
- CodeQL run 49580927499: success
- Open Dependabot alerts after the push: 0
