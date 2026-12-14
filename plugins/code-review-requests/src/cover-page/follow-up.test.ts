// "Changes since your last review" (follow-up.ts): your last review, the files changed since and
// the responses to your comments, from GitLab's REST answers.
import { assert, test } from 'orca/testing'
import { filesSince, followUpOf, lastReviewOf, responsesOf, versionAt, type RestDiscussion, type RestNote } from './follow-up'
import type { RestDiff } from './render'

const ME = 'me'

function note(author: string, body: string, at: string, extra: Partial<RestNote> = {}): RestNote {
  return { id: 0, body, author: { username: author, name: author.toUpperCase() }, created_at: at, system: false, ...extra }
}

function thread(notes: RestNote[], first: Partial<RestNote> = {}): RestDiscussion {
  const [opening, ...rest] = notes
  return { id: 'd', individual_note: false, notes: [{ resolvable: true, resolved: false, ...opening!, ...first }, ...rest] }
}

function diff(path: string, body: string, extra: Partial<RestDiff> = {}): RestDiff {
  return { old_path: path, new_path: path, new_file: false, renamed_file: false, deleted_file: false, diff: body, ...extra }
}

const T1 = '2026-12-01T10:00:00.000Z'
const T2 = '2026-12-02T10:00:00.000Z'
const T3 = '2026-12-03T10:00:00.000Z'
const T4 = '2026-12-04T10:00:00.000Z'

test('your last review is your last note, an approval (a system note) included; without one there is none', () => {
  const approval = { id: 'a', individual_note: true, notes: [note(ME, 'approved this merge request', T3, { system: true })] }
  assert.equal(lastReviewOf(ME, [thread([note(ME, 'Rename this', T1)]), approval, thread([note('ada', 'Hi', T4)])]), T3)
  assert.equal(lastReviewOf(ME, [thread([note('ada', 'Hi', T4)])]), null)
})

test('the reviewed version is the newest one GitLab had at your last review', () => {
  const versions = [
    { id: 3, head_commit_sha: 'c', created_at: T4 },
    { id: 2, head_commit_sha: 'b', created_at: T2 },
    { id: 1, head_commit_sha: 'a', created_at: T1 }
  ]
  assert.equal(versionAt(versions, T3)?.id, 2)
  assert.equal(versionAt(versions, '2026-11-01T00:00:00.000Z'), null)
})

test("a file is listed when its change differs from the reviewed one; moved hunk line numbers (a rebase) don't count", () => {
  const reviewed = [
    diff('same.ts', '@@ -1,2 +1,2 @@\n-a\n+b\n'),
    diff('moved.ts', '@@ -10,2 +10,2 @@\n-a\n+b\n'),
    diff('edited.ts', '@@ -1 +1 @@\n-a\n+b\n'),
    diff('dropped.ts', '@@ -1 +1 @@\n-a\n+b\n'),
    diff('huge.ts', '', { too_large: true })
  ]
  const latest = [
    diff('same.ts', '@@ -1,2 +1,2 @@\n-a\n+b\n'),
    diff('moved.ts', '@@ -14,2 +14,2 @@\n-a\n+b\n'),
    diff('edited.ts', '@@ -1 +1 @@\n-a\n+c\n'),
    diff('huge.ts', '', { too_large: true }),
    diff('new.ts', '@@ -0,0 +1 @@\n+x\n', { new_file: true })
  ]
  assert.deepEqual(filesSince(reviewed, latest), [
    { path: 'edited.ts', change: 'changed' },
    { path: 'huge.ts', change: 'unknown' },
    { path: 'new.ts', change: 'added' },
    { path: 'dropped.ts', change: 'reverted' }
  ])
})

test("your threads with replies since your last note, resolved since or still open are listed; settled ones aren't", () => {
  const position = { new_path: 'src/login.ts', new_line: 12 }
  const discussions: RestDiscussion[] = [
    // Answered and resolved after your note.
    thread([note(ME, 'Rename this', T1, { position }), note('ada', 'Done', T3)], {
      resolved: true,
      resolved_by: { username: 'ada', name: 'Ada' },
      resolved_at: T3
    }),
    // Open, no reply.
    thread([note(ME, 'Why?', T1)]),
    // Settled before: you answered the reply, and it was resolved then.
    thread([note(ME, 'Typo', T1), note('ada', 'Fixed', T1), note(ME, 'Thanks', T2)], {
      resolved: true,
      resolved_by: { username: 'ada' },
      resolved_at: T2
    }),
    // Someone else's thread from before and one from after your review.
    thread([note('bob', 'Old question', T1)]),
    { id: 'x', individual_note: true, notes: [note('ada', 'Addressed everything', T3)] }
  ]

  const { threads, others } = responsesOf(ME, discussions, T2)

  assert.deepEqual(threads, [
    {
      location: 'src/login.ts:12',
      opening: { author: 'ME', body: 'Rename this', createdAt: T1, mine: true },
      replies: [{ author: 'ADA', body: 'Done', createdAt: T3 }],
      resolvedBy: 'Ada',
      open: false
    },
    {
      location: null,
      opening: { author: 'ME', body: 'Why?', createdAt: T1, mine: true },
      replies: [],
      resolvedBy: null,
      open: true
    }
  ])
  assert.deepEqual(others, [{ author: 'ADA', body: 'Addressed everything', createdAt: T3, location: null }])
})

test('without new versions since your last review, no files changed', () => {
  const followUp = followUpOf({
    me: ME,
    discussions: [],
    versions: [{ id: 1, head_commit_sha: 'a', created_at: T1 }],
    reviewedAt: T2,
    reviewedDiffs: null,
    latestDiffs: [diff('a.ts', '@@ -1 +1 @@\n-a\n+b\n')]
  })
  assert.deepEqual(followUp.files, [])
  assert.deepEqual(followUp.reviewed, { versionId: 1, headSha: 'a' })
})
