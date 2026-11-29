/** Summarizes JUnit reports without publishing test inputs or failure payloads. */
const fs = require('fs');
const path = require('path');

const REPORTS = [
  ['report.xml', 'First run'],
  ['report-dark.xml', 'Dark mode'],
  ['report-retry.xml', 'Retry'],
  ['report-dark-retry.xml', 'Dark mode retry'],
];

function readReport(xml) {
  // Still summarize a setup failure if npm ci never installed dependencies.
  const { XMLParser, XMLValidator } = require('fast-xml-parser');
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) {
    throw new Error('Invalid JUnit report');
  }
  const root = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    processEntities: false,
  }).parse(xml);
  const counts = { passed: 0, failed: 0, skipped: 0, seconds: 0 };
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'testcase') {
        for (const test of Array.isArray(value) ? value : [value]) {
          if (Object.hasOwn(test, 'failure') || Object.hasOwn(test, 'error'))
            counts.failed += 1;
          else if (Object.hasOwn(test, 'skipped')) counts.skipped += 1;
          else counts.passed += 1;
          const seconds = Number(test.time ?? 0);
          if (Number.isFinite(seconds) && seconds > 0)
            counts.seconds += seconds;
        }
      } else if (Array.isArray(value)) value.forEach(walk);
      else walk(value);
    }
  };
  walk(root);
  return counts;
}

function buildSummary(directory, platform, status, artifactUrl, runUrl) {
  if (!['ios', 'android', 'web'].includes(platform))
    throw new Error('Unknown E2E platform');
  const lines = [
    `## E2E — ${platform}`,
    '',
    `Job result: **${['success', 'failure', 'cancelled'].includes(status) ? status : 'unknown'}**.`,
    '',
    '| Attempt | Passed | Failed | Skipped | Test duration |',
    '| --- | ---: | ---: | ---: | ---: |',
  ];
  const retried = [
    'attempt-retry.started',
    'report-retry.xml',
    'report-dark-retry.xml',
  ].some(file => fs.existsSync(path.join(directory, file)));
  for (const [file, label] of REPORTS) {
    if (platform === 'web' && file.includes('dark')) continue;
    if (file.includes('retry') && !retried) continue;
    const report = path.join(directory, file);
    if (!fs.existsSync(report)) {
      lines.push(
        `| ${label} | — | No report: tests may not have started | — | — |`
      );
      continue;
    }
    try {
      const c = readReport(fs.readFileSync(report, 'utf8'));
      lines.push(
        `| ${label} | ${c.passed} | ${c.failed} | ${c.skipped} | ${c.seconds.toFixed(1)}s |`
      );
    } catch {
      lines.push(`| ${label} | — | unreadable report | — | — |`);
    }
  }
  lines.push(
    '',
    `Retry used: **${retried ? 'yes' : 'no'}**.`,
    '',
    'Durations sum testcase times; setup and build time are excluded. Earlier attempts remain visible.'
  );
  for (const [label, url] of [
    ['Results artifact', artifactUrl],
    ['Workflow run', runUrl],
  ]) {
    if (
      typeof url === 'string' &&
      /^https:\/\/github\.com\/[\w./-]+$/.test(url)
    )
      lines.push('', `[${label}](${url})`);
  }
  return `${lines.join('\n')}\n`;
}

if (require.main === module) {
  const [platform, directory, status] = process.argv.slice(2);
  const runUrl =
    process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
      ? `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : undefined;
  const summary = buildSummary(
    directory,
    platform,
    status,
    process.env.E2E_ARTIFACT_URL,
    runUrl
  );
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  else process.stdout.write(summary);
}
module.exports = { readReport, buildSummary };
