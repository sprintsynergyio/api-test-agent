import { loadRobotCases, RobotError } from './robot';

// npm run robot:preview <file.robot | folder> [--full]
// Shows how Robot Framework suites convert to test cases, before any run: no model call, no request,
// nothing written. Each case: ID, title, main request, expected result; then every warning. --full also
// prints the steps, preconditions and test data. Secrets are already removed from the cases.

function main() {
  const args = process.argv.slice(2);
  const full = args.includes('--full');
  const target = args.find((a) => !a.startsWith('--'));
  if (!target) {
    console.error('usage: npm run robot:preview -- <file.robot | folder> [--full]');
    process.exit(2);
  }
  const sheet = loadRobotCases(target);
  const manual = sheet.cases.filter((c) => c.automation).length;
  const noRequest = sheet.cases.filter((c) => !c.method).length;
  console.log(`${sheet.cases.length} test case(s) from ${target}: ${manual} manual, ${noRequest} without a recognised request, ${sheet.warnings.length} warning(s)`);
  for (const c of sheet.cases) {
    const request = c.steps.split('\n')[0];
    const tags = [c.jira && `jira ${c.jira}`, c.knownIssue && `known issue ${c.knownIssue}`, c.automation && 'manual', c.documented5xx && 'documented 5xx', c.priority && `priority ${c.priority}`].filter(Boolean).join(', ');
    console.log(`\n${c.id}  ${c.title}${tags ? `  [${tags}]` : ''}`);
    console.log(`  request:  ${c.method ? request : '(none recognised)'}`);
    console.log(`  expected: ${c.expected ? c.expected.split('\n').join('\n            ') : '(nothing)'}`);
    if (full) {
      console.log(`  steps:\n    ${c.steps.split('\n').join('\n    ')}`);
      if (c.preconditions) console.log(`  preconditions:\n    ${c.preconditions.split('\n').join('\n    ')}`);
      if (c.testData) console.log(`  test data: ${c.testData}`);
    }
  }
  if (sheet.warnings.length) {
    console.log('\nWarnings:');
    for (const w of sheet.warnings) console.log(`  ${w.caseId ? `${w.caseId}: ` : ''}${w.message}`);
  }
}

// Piped into head or less that closes early: stop quietly.
process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') process.exit(0);
  throw err;
});

try {
  main();
} catch (err) {
  console.error(`robot preview FAILED ${err instanceof RobotError ? err.message : String((err as Error)?.message ?? err).split('\n')[0]}`);
  process.exit(1);
}
