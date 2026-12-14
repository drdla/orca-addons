// A follow-up round's Review Cover Page, end to end through the worker: after the user reviewed
// and the author re-requested, Start review builds the page with "Changes since your last review"
// (the files changed since and the responses to the user's comments) before the whole merge
// request, also when the author only answered. GitLab, the orca CLI, git, files and the clock
// are fakes.
import { assert, mockHost, test } from 'orca/testing'
import { fakeDeps, type Fakes } from './fakes'
import { CONFIGURED, MINUTE, startWorker as startHarness } from './testing/worker-harness'

const MR_URL = 'https://gitlab.example.com/acme/api/-/merge_requests/7'
const REPO = { repoId: 'repo-api', projectId: 'git:gitlab.example.com/acme/api', path: '/src/api' }
const WORKTREE = '/wt/review-api-7'
const PAGE = `${WORKTREE}/.orca-review/merge-request.md`
const MR_HEAD_REF = 'refs/remotes/origin/merge-requests/7'

function hostOf() {
  return mockHost({
    settings: CONFIGURED,
    results: {
      'workspace.list': {
        workspaces: [{ id: 'ws-0', kind: 'worktree' as const, name: 'review-api-7', path: WORKTREE, branch: null, hostId: 'local' }],
        truncated: false
      },
      'workspace.open': { opened: true },
      'editor.open': { opened: true }
    }
  })
}

const tick = (fakes: Fakes) => fakes.clock.advance(5 * MINUTE)

/** MR !7 by Ada with a Review Workspace at its head; the user commented on a line and approved. */
async function reviewed(fakes: Fakes) {
  const mr = fakes.gitlab.addMergeRequest({ projectPath: 'acme/api', iid: 7, title: 'Add login', author: 'ada', targetBranch: 'main' })
  fakes.gitlab.setDiffs('acme/api', 7, [
    { old_path: 'src/login.ts', new_path: 'src/login.ts', diff: '@@ -1 +1 @@\n-a\n+b\n' },
    { old_path: 'src/util.ts', new_path: 'src/util.ts', diff: '@@ -1 +1 @@\n-x\n+y\n' }
  ])
  fakes.cli.addRepo(REPO)
  fakes.cli.addWorktree({ name: 'review-api-7', repoId: REPO.repoId, path: WORKTREE, references: [MR_URL] })
  fakes.git.setHead(WORKTREE, mr.diffRefs.headSha)
  fakes.git.setRef(WORKTREE, MR_HEAD_REF, mr.diffRefs.headSha)
  const { worker } = await startHarness(fakes, CONFIGURED, hostOf())
  await tick(fakes)
  const comment = fakes.gitlab.addDiscussion('acme/api', 7, [
    { author: fakes.gitlab.me, body: 'Rename this', position: { new_path: 'src/login.ts', new_line: 1 } }
  ])
  fakes.gitlab.approve('acme/api', 7)
  await tick(fakes)
  return { mr, worker, comment }
}

test('Start review on a re-requested review opens the page with the changed files and the replies, then the whole merge request', async () => {
  const fakes = fakeDeps()
  const { mr, worker, comment } = await reviewed(fakes)

  fakes.gitlab.reply('acme/api', 7, comment, 'ada', 'Renamed it.')
  fakes.gitlab.resolve('acme/api', 7, comment, 'ada')
  fakes.gitlab.push('acme/api', 7)
  fakes.gitlab.setDiffs('acme/api', 7, [
    { old_path: 'src/login.ts', new_path: 'src/login.ts', diff: '@@ -1 +1 @@\n-a\n+renamed\n' },
    { old_path: 'src/util.ts', new_path: 'src/util.ts', diff: '@@ -1 +1 @@\n-x\n+y\n' },
    { old_path: 'src/new.ts', new_path: 'src/new.ts', diff: '@@ -0,0 +1 @@\n+n\n', new_file: true }
  ])
  fakes.gitlab.reRequestReview('acme/api', 7)
  await tick(fakes)
  fakes.git.setRemoteMergeRequestHead(7, mr.diffRefs.headSha)

  await worker.request('rr.startReview', { url: MR_URL, withAgent: false })

  const page = fakes.files.peek(PAGE)!
  assert.ok(page.includes('## Changes since your last review'), page)
  assert.ok(page.includes('### Files changed since then (2)'), page)
  assert.ok(page.includes('| `src/login.ts` | changed |'), page)
  assert.ok(page.includes('| `src/new.ts` | newly changed |'), page)
  assert.equal(page.includes('| `src/util.ts` | changed |'), false, 'unchanged since the review')
  assert.ok(page.includes('#### `src/login.ts:1` · resolved by ada'), page)
  assert.ok(page.includes('**ada** replied:\n\n> Renamed it.'), page)
  assert.ok(page.indexOf('## Changes since your last review') < page.indexOf('## Description'), page)
  assert.ok(page.includes('## Changed files (3)'), 'the whole merge request below')
  await worker.deactivate()
})

test('a re-request without new commits still rebuilds the page: the author may only have answered', async () => {
  const fakes = fakeDeps()
  const { worker, comment } = await reviewed(fakes)
  // The first round's page, for the commit the workspace is still at.
  await worker.request('rr.openCoverPage', { url: MR_URL })
  assert.equal(fakes.files.peek(PAGE)!.includes('Rename this'), true, 'the user had reviewed before')
  assert.equal(fakes.files.peek(PAGE)!.includes('Why not?'), false)

  fakes.gitlab.reply('acme/api', 7, comment, 'ada', 'Why not?')
  fakes.gitlab.reRequestReview('acme/api', 7)
  await tick(fakes)

  await worker.request('rr.startReview', { url: MR_URL, withAgent: false })

  const page = fakes.files.peek(PAGE)!
  assert.ok(page.includes('**ada** replied:\n\n> Why not?'), page)
  assert.ok(page.includes('None: no new commits change the merge request.'), page)
  await worker.deactivate()
})

test('a first review has no follow-up section', async () => {
  const fakes = fakeDeps()
  const mr = fakes.gitlab.addMergeRequest({ projectPath: 'acme/api', iid: 7, title: 'Add login', author: 'ada', targetBranch: 'main' })
  fakes.gitlab.addDiscussion('acme/api', 7, [{ author: 'bob', body: 'Looks fine' }])
  fakes.cli.addRepo(REPO)
  fakes.cli.addWorktree({ name: 'review-api-7', repoId: REPO.repoId, path: WORKTREE, references: [MR_URL] })
  fakes.git.setHead(WORKTREE, mr.diffRefs.headSha)
  const { worker } = await startHarness(fakes, CONFIGURED, hostOf())
  await tick(fakes)

  await worker.request('rr.startReview', { url: MR_URL, withAgent: false })

  const page = fakes.files.peek(PAGE)!
  assert.equal(page.includes('Changes since your last review'), false, page)
  assert.equal(page.includes('## Description'), false, page)
  await worker.deactivate()
})
