/** Keeps one open issue while syncing is broken, and closes it once a sync succeeds again. */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const MAX_AGE_HOURS = 24;
const TITLE = 'Automatic sync needs attention';

export function decide({ runResult, landed = false, lastSuccessAt, now, openIssue }) {
  if (runResult === 'success') {
    return { action: openIssue ? 'close' : 'none' };
  }
  const lastSuccessMs = lastSuccessAt ? Date.parse(lastSuccessAt) : NaN;
  const hasLastSuccess = Number.isFinite(lastSuccessMs);
  const ageHours = hasLastSuccess ? (now - lastSuccessMs) / 3_600_000 : Infinity;
  const stale = ageHours > MAX_AGE_HOURS;
  if (runResult === 'failure' || stale) {
    const age = hasLastSuccess ? `The last successful sync was ${lastSuccessAt}.` : 'No sync has succeeded yet.';
    const cause =
      runResult === 'failure'
        ? landed
          ? 'The latest sync updated main, but a later step failed.'
          : 'The latest sync failed, so main was not changed.'
        : `No sync has succeeded for ${MAX_AGE_HOURS} hours.`;
    return { action: openIssue ? 'none' : 'open', body: `${cause} ${age}` };
  }
  return { action: 'none' };
}

export function buildCreateIssueArgs({ title = TITLE, assignee, body }) {
  const trimmedAssignee = assignee?.trim();
  return [
    'issue',
    'create',
    '--title',
    title,
    ...(trimmedAssignee ? ['--assignee', trimmedAssignee] : []),
    '--body',
    body,
  ];
}

function gh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8' }).trim();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const runResult = process.env.SYNC_RESULT || null;
  const landed = process.env.SYNC_LANDED === 'true';
  const lastSuccessAt =
    runResult === 'success'
      ? new Date().toISOString()
      : gh('run', 'list', '--workflow', 'sync.yml', '--status', 'success', '--limit', '1', '--json', 'updatedAt', '--jq', '.[0].updatedAt // ""') || null;
  const openIssue = gh('issue', 'list', '--state', 'open', '--search', `"${TITLE}" in:title`, '--json', 'number', '--jq', '.[0].number // ""') || null;
  const { action, body } = decide({ runResult, landed, lastSuccessAt, now: Date.now(), openIssue });
  const runs = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/workflows/sync.yml`;
  if (action === 'open') {
    gh(...buildCreateIssueArgs({ title: TITLE, assignee: process.env.SYNC_ALERT_ASSIGNEE, body: `${body}\n\nRuns: ${runs}` }));
  } else if (action === 'close') {
    gh('issue', 'close', openIssue, '--comment', 'Syncing works again.');
  }
  console.log(`${action}${body ? `: ${body}` : ''}`);
}
