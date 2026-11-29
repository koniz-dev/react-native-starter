/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

const { readReport, buildSummary } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../../scripts/e2e/summary.js') as {
    readReport(xml: string): {
      passed: number;
      failed: number;
      skipped: number;
      seconds: number;
    };
    buildSummary(
      dir: string,
      platform: string,
      status: string,
      artifact?: string,
      run?: string
    ): string;
  };

const report =
  '<testsuites><testsuite><testcase name="ok" time="1.25"/><testcase time="2"><failure message="PRIVATE"/></testcase><testcase><error/></testcase><testcase><skipped/></testcase></testsuite></testsuites>';
let directory: string;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-summary-'));
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

it('counts nested suites, errors, skipped cases and testcase durations', () => {
  expect(readReport(report)).toEqual({
    passed: 1,
    failed: 2,
    skipped: 1,
    seconds: 3.25,
  });
  expect(
    readReport('<testsuite><testcase time="NaN"/></testsuite>').seconds
  ).toBe(0);
});

it('keeps failed attempts visible when a retry passes, and includes dark mode', () => {
  fs.writeFileSync(path.join(directory, 'report.xml'), report);
  fs.writeFileSync(
    path.join(directory, 'report-retry.xml'),
    '<testsuite><testcase time="4"/></testsuite>'
  );
  fs.writeFileSync(
    path.join(directory, 'report-dark-retry.xml'),
    '<testsuite><testcase time="3"/></testsuite>'
  );
  const summary = buildSummary(
    directory,
    'ios',
    'success',
    'https://github.com/o/r/actions/runs/1/artifacts/2'
  );
  expect(summary).toContain('| First run | 1 | 2 | 1 | 3.3s |');
  expect(summary).toContain('| Retry | 1 | 0 | 0 | 4.0s |');
  expect(summary).toContain('| Dark mode retry | 1 | 0 | 0 | 3.0s |');
  expect(summary).toContain('Retry used: **yes**');
  expect(summary).toContain('[Results artifact]');
  expect(summary).not.toContain('PRIVATE');
});

it('reports missing and malformed results without claiming tests passed', () => {
  expect(buildSummary(directory, 'android', 'failure')).toContain('No report');
  fs.writeFileSync(path.join(directory, 'report.xml'), '<broken');
  expect(buildSummary(directory, 'web', 'failure')).toContain(
    'unreadable report'
  );
  expect(() => readReport('<!DOCTYPE x><testsuite/>')).toThrow('Invalid');
});

it('handles successful first runs and refuses unsafe links and platforms', () => {
  fs.writeFileSync(
    path.join(directory, 'report-dark.xml'),
    '<testsuite><testcase/></testsuite>'
  );
  const summary = buildSummary(
    directory,
    'android',
    'success',
    'javascript:alert(1)',
    'https://github.com/o/r/actions/runs/1'
  );
  expect(summary).toContain('| Dark mode | 1 | 0 | 0 | 0.0s |');
  expect(summary).toContain('Retry used: **no**');
  expect(summary).toContain('[Workflow run]');
  expect(summary).not.toContain('javascript');
  expect(() => buildSummary(directory, 'unknown', 'success')).toThrow(
    'Unknown'
  );
});

it('records a retry even when the driver never produced its report', () => {
  fs.writeFileSync(path.join(directory, 'attempt-retry.started'), '');
  expect(buildSummary(directory, 'ios', 'failure')).toContain(
    'Retry used: **yes**'
  );
});

it('appends the summary to the CI summary file without overwriting earlier sections', () => {
  const summaryFile = path.join(directory, 'summary.md');
  fs.writeFileSync(summaryFile, 'Earlier section\n');
  const result = spawnSync(
    process.execPath,
    ['scripts/e2e/summary.js', 'web', directory, 'failure'],
    {
      cwd: path.resolve(__dirname, '../..'),
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_STEP_SUMMARY: summaryFile,
        GITHUB_REPOSITORY: 'owner/app',
        GITHUB_RUN_ID: '42',
      },
    }
  );
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('');
  expect(fs.readFileSync(summaryFile, 'utf8')).toContain(
    'Earlier section\n## E2E — web'
  );
  expect(fs.readFileSync(summaryFile, 'utf8')).toContain(
    'https://github.com/owner/app/actions/runs/42'
  );
});
