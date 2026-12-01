import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endStatus, moveCard, START_STATUS } from '../board.mjs';

/* A stand-in for GitHub: the REST issue lookup and the project's GraphQL
   calls. It records the Status option that was set. */
function fakeGitHub() {
  const seen = { status: null, issueAuth: null, boardAuth: null };
  const options = ['New', 'Todo', 'In Progress', 'In Review', 'Blocked', 'Done'].map(name => ({ id: name, name }));
  const fetchImpl = async (url, init = {}) => {
    const answer = data => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) });
    if (url.includes('/repos/')) { seen.issueAuth = init.headers.Authorization; return answer({ node_id: 'I_kw17' }); }
    seen.boardAuth = init.headers.Authorization;
    const { query, variables } = JSON.parse(init.body);
    if (/repositoryOwner/.test(query)) return answer({ data: { repositoryOwner: { projectV2: { id: 'P', title: 'feedback-tracker', field: { id: 'F', options } } } } });
    if (/addProjectV2ItemById/.test(query)) return answer({ data: { addProjectV2ItemById: { item: { id: 'ITEM' } } } });
    seen.status = variables.option;
    return answer({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'ITEM' } } } });
  };
  return { seen, fetchImpl };
}
const ENV = { PROJECT_OWNER: 'blockchainluffy', PROJECT_NUMBER: '1', BOARD_TOKEN: 'board-token', GH_TOKEN: 'job-token', ISSUE: '17', GITHUB_REPOSITORY: 'blockchainluffy/indie-chat' };

test('the run ends In Review only when the pull request step passed, otherwise Blocked', () => {
  assert.equal(endStatus('success'), 'In Review');
  for (const outcome of ['skipped', 'failure', 'cancelled', '', undefined]) assert.equal(endStatus(outcome), 'Blocked', String(outcome));
});

test('start moves the card to In Progress, looking the issue up with the job token and the board with the board token', async () => {
  const gh = fakeGitHub();
  assert.deepEqual(await moveCard({ phase: 'start', env: ENV, fetchImpl: gh.fetchImpl }), { status: START_STATUS });
  assert.equal(gh.seen.status, 'In Progress');
  assert.equal(gh.seen.issueAuth, 'Bearer job-token');
  assert.equal(gh.seen.boardAuth, 'Bearer board-token');
});

test('end sets In Review after a pull request and Blocked without one', async () => {
  const pr = fakeGitHub();
  await moveCard({ phase: 'end', env: { ...ENV, PR_OUTCOME: 'success' }, fetchImpl: pr.fetchImpl });
  assert.equal(pr.seen.status, 'In Review');
  const none = fakeGitHub();
  await moveCard({ phase: 'end', env: { ...ENV, PR_OUTCOME: 'skipped' }, fetchImpl: none.fetchImpl });
  assert.equal(none.seen.status, 'Blocked');
});

test('without a board nothing is called, and without a token it is an error the step turns into a warning', async () => {
  const gh = fakeGitHub();
  assert.deepEqual(await moveCard({ phase: 'start', env: { ...ENV, PROJECT_OWNER: '' }, fetchImpl: gh.fetchImpl }), { skipped: 'no board configured' });
  assert.equal(gh.seen.issueAuth, null);
  await assert.rejects(moveCard({ phase: 'start', env: { ...ENV, BOARD_TOKEN: '' }, fetchImpl: gh.fetchImpl }), /no token for the board/);
  await assert.rejects(moveCard({ phase: 'middle', env: ENV, fetchImpl: gh.fetchImpl }), /usage/);
});
