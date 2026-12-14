// "Changes since your last review" on the Review Cover Page: what a follow-up round needs before
// the whole merge request. Pure: GitLab's REST answers in, a FollowUp out (render.ts draws it).
//
// - Your last review is the last note you wrote on the merge request, system notes included (an
//   approval or a request for changes is one). With none, there is no follow-up.
// - The files are compared against the merge request's diff version GitLab had then, file by file:
//   a file is listed when its change against the target differs from the one you reviewed. Unlike
//   a plain diff between the two heads, a rebase onto a newer target doesn't list the target's
//   changes.
// - The responses are the threads you wrote in: the replies by others after your last note in
//   each, whether it was resolved since, and threads still open. New comments by others outside
//   your threads are listed apart.
import type { RestDiff } from './render'

/** A note of `GET …/discussions`, only the fields read. */
export type RestNote = {
  id: number
  body: string
  author: { username: string; name?: string }
  created_at: string
  system: boolean
  resolvable?: boolean
  resolved?: boolean
  resolved_by?: { username: string; name?: string } | null
  resolved_at?: string | null
  position?: { new_path?: string | null; old_path?: string | null; new_line?: number | null; old_line?: number | null } | null
}

/** One item of `GET …/discussions`. */
export type RestDiscussion = { id: string; individual_note: boolean; notes: RestNote[] }

/** One item of `GET …/versions` (newest first). */
export type RestVersion = { id: number; head_commit_sha: string; created_at: string }

export type FileSince = {
  path: string
  /** `changed`: its change differs from the one reviewed; `added`: it wasn't in the merge request
   * then; `reverted`: it no longer is; `unknown`: GitLab left out a diff, so it may have changed. */
  change: 'changed' | 'added' | 'reverted' | 'unknown'
}

export type NoteSince = { author: string; body: string; createdAt: string }

export type ThreadSince = {
  /** `path:line`, `path`, or null for a general comment. */
  location: string | null
  /** The thread's first note. */
  opening: NoteSince & { mine: boolean }
  /** Notes by others after your last note in the thread. */
  replies: NoteSince[]
  /** Who resolved it since your last note there, or null. */
  resolvedBy: string | null
  /** Resolvable and still unresolved. */
  open: boolean
}

export type FollowUp = {
  /** When you last wrote on the merge request (ISO 8601). */
  reviewedAt: string
  /** The version GitLab had then, or null when it has none that old. */
  reviewed: { versionId: number; headSha: string } | null
  /** GitLab's latest version, for the compare link; null without versions. */
  latestVersionId: number | null
  /** The files whose change differs from the reviewed version; null when it is unknown. */
  files: FileSince[] | null
  threads: ThreadSince[]
  /** Comments by others since, outside your threads. */
  others: (NoteSince & { location: string | null })[]
}

/** When `me` last wrote on the merge request, or null when they never did. */
export function lastReviewOf(me: string, discussions: RestDiscussion[]): string | null {
  let last: string | null = null
  for (const d of discussions) {
    for (const n of d.notes) if (n.author.username === me && (last === null || later(n.created_at, last))) last = n.created_at
  }
  return last
}

/** The newest version created at or before `at`, from `GET …/versions` (any order). */
export function versionAt(versions: RestVersion[], at: string): RestVersion | null {
  const older = versions.filter((v) => Date.parse(v.created_at) <= Date.parse(at))
  return older.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] ?? null
}

/** The files whose change against the target differs between the two versions' diffs. */
export function filesSince(reviewed: RestDiff[], latest: RestDiff[]): FileSince[] {
  const before = new Map(reviewed.map((d) => [d.new_path, d]))
  const files: FileSince[] = []
  for (const now of latest) {
    const then = before.get(now.new_path)
    before.delete(now.new_path)
    if (then === undefined) files.push({ path: now.new_path, change: 'added' })
    else if (!hasPatch(then) || !hasPatch(now)) files.push({ path: now.new_path, change: 'unknown' })
    else if (changeOf(then) !== changeOf(now)) files.push({ path: now.new_path, change: 'changed' })
  }
  for (const then of before.values()) files.push({ path: then.new_path, change: 'reverted' })
  return files
}

function hasPatch(diff: RestDiff): boolean {
  return !diff.too_large && !diff.collapsed && (diff.diff !== '' || diff.new_file || diff.deleted_file || diff.renamed_file)
}

/** A file's change without hunk line numbers, which move when other lines (or the target) do. */
function changeOf(diff: RestDiff): string {
  const kind = diff.new_file ? 'A' : diff.deleted_file ? 'D' : diff.renamed_file ? `R ${diff.old_path}` : 'M'
  return `${kind}\n${diff.diff.replace(/^@@ [^@]* @@/gm, '@@')}`
}

/** Your threads with what happened since, and others' new comments outside them. */
export function responsesOf(
  me: string,
  discussions: RestDiscussion[],
  reviewedAt: string
): Pick<FollowUp, 'threads' | 'others'> {
  const threads: ThreadSince[] = []
  const others: FollowUp['others'] = []
  for (const d of discussions) {
    const notes = d.notes.filter((n) => !n.system)
    const first = notes[0]
    if (first === undefined) continue
    const mine = notes.filter((n) => n.author.username === me)
    if (mine.length === 0) {
      for (const n of notes) if (later(n.created_at, reviewedAt)) others.push({ ...noteOf(n), location: locationOf(first) })
      continue
    }
    const lastMine = mine.map((n) => n.created_at).reduce((a, b) => (later(b, a) ? b : a))
    const replies = notes.filter((n) => n.author.username !== me && later(n.created_at, lastMine)).map(noteOf)
    const resolvedSince = first.resolved === true && (first.resolved_at == null || later(first.resolved_at, lastMine))
    const open = first.resolvable === true && first.resolved !== true
    if (replies.length === 0 && !resolvedSince && !open) continue
    threads.push({
      location: locationOf(first),
      opening: { ...noteOf(first), mine: first.author.username === me },
      replies,
      resolvedBy: resolvedSince ? nameOf(first.resolved_by ?? null) : null,
      open
    })
  }
  return { threads, others }
}

/** Puts the parts together; `reviewedDiffs` is null when the reviewed version wasn't read. */
export function followUpOf(input: {
  me: string
  discussions: RestDiscussion[]
  versions: RestVersion[]
  reviewedAt: string
  reviewedDiffs: RestDiff[] | null
  latestDiffs: RestDiff[]
}): FollowUp {
  const reviewed = versionAt(input.versions, input.reviewedAt)
  const latest = [...input.versions].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] ?? null
  let files: FileSince[] | null = null
  if (reviewed !== null && latest !== null && reviewed.id === latest.id) files = []
  else if (input.reviewedDiffs !== null) files = filesSince(input.reviewedDiffs, input.latestDiffs)
  return {
    reviewedAt: input.reviewedAt,
    reviewed: reviewed === null ? null : { versionId: reviewed.id, headSha: reviewed.head_commit_sha },
    latestVersionId: latest?.id ?? null,
    files,
    ...responsesOf(input.me, input.discussions, input.reviewedAt)
  }
}

/** Whether ISO 8601 time `a` is after `b`. */
function later(a: string, b: string): boolean {
  return Date.parse(a) > Date.parse(b)
}

function noteOf(n: RestNote): NoteSince {
  return { author: nameOf(n.author) ?? n.author.username, body: n.body, createdAt: n.created_at }
}

function nameOf(user: { username: string; name?: string } | null): string | null {
  if (user === null) return null
  return user.name !== undefined && user.name !== '' ? user.name : user.username
}

function locationOf(n: RestNote): string | null {
  const p = n.position
  if (p == null) return null
  const path = p.new_path ?? p.old_path ?? null
  if (path === null) return null
  const line = p.new_line ?? p.old_line ?? null
  return line === null ? path : `${path}:${line}`
}
