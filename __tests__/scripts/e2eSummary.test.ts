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
const fixture = (name: string) =>
  fs.readFileSync(
    path.resolve(__dirname, '../../testing/fixtures/e2e', name),
    'utf8'
  );
let directory: string;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-summary-'));
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

it('does not count unfinished flows as passed in a report from Maestro 2.11.0', () => {
  const xml = fixture('maestro-2.11.0-incomplete.xml');
  expect(readReport(xml)).toEqual({
    passed: 1,
    failed: 0,
    skipped: 3,
    seconds: 0,
  });
  fs.writeFileSync(path.join(directory, 'report.xml'), xml);
  expect(buildSummary(directory, 'ios', 'cancelled')).toContain(
    '| First run | 1 | 0 | 3 | 0.0s |'
  );
});

it('classifies every status emitted by the pinned Maestro reporter', () => {
  expect(readReport(fixture('maestro-2.11.0-all-statuses.xml'))).toEqual({
    passed: 2,
    failed: 1,
    skipped: 6,
    seconds: 0,
  });
});

it('counts an ERROR status as failed even without a failure payload', () => {
  expect(
    readReport('<testsuite><testcase status="ERROR"/></testsuite>')
  ).toEqual({
    passed: 0,
    failed: 1,
    skipped: 0,
    seconds: 0,
  });
});

it('refuses unknown statuses instead of guessing that they passed', () => {
  const xml = '<testsuite><testcase status="FUTURE_STATE"/></testsuite>';
  expect(() => readReport(xml)).toThrow('Unrecognized');
  fs.writeFileSync(path.join(directory, 'report.xml'), xml);
  expect(buildSummary(directory, 'android', 'failure')).toContain(
    'unreadable report'
  );
});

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
