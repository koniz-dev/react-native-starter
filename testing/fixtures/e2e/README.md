# E2E report fixtures

The two XML files are unmodified output from the actual
`JUnitTestSuiteReporter` bundled with Maestro CLI **2.11.0**, the version
pinned in the native E2E workflows. They use controlled execution-summary
models to exercise statuses that a successful device run never produces;
they are not recordings of failed device runs or hand-written JUnit XML.
They contain no account data.

- `maestro-2.11.0-incomplete.xml` reproduces the bug: one `SUCCESS`, plus
  `PENDING`, `CANCELED`, and `STOPPED`, without `<skipped>` elements.
- `maestro-2.11.0-all-statuses.xml` includes every status from that CLI's
  `FlowStatus` enum, including an `ERROR` with its real `<failure>` element.

Regenerate from the repository root with Java 17+ and that CLI's libraries:

```bash
MAESTRO_LIB=/path/to/maestro/lib
java -cp "$MAESTRO_LIB/*" testing/fixtures/e2e/GenerateMaestroReports.java
```

The generator uses reflection only to construct Kotlin models whose nullable
Duration fields give them private primary constructors. Serialization is
performed by Maestro itself; Jest reads the checked-in XML and needs no
Java or Maestro installation. The CLI's status view counts `SUCCESS` and
`WARNING` as completed passes, and its suite model treats `ERROR` as failure.
