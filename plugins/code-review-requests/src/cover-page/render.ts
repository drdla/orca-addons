// The Review Cover Page (#55): a read-only Markdown snapshot of a merge request that a Review
// Workspace opens in Orca's main view, with everything to read before the code: title,
// description and the changed-file list. Pure: GitLab's REST answers in, Markdown out.
// Agent Findings are left out on purpose. In a follow-up round (follow-up.ts) it starts with
// "Changes since your last review": the files changed since and the responses to your comments.
import type { FileSince, FollowUp } from './follow-up'

/** `GET /projects/:id/merge_requests/:iid`, only the fields read. */
export type RestMergeRequest = {
  iid: number
  title: string
  description: string | null
  web_url: string
  /** The MR's head commit on GitLab now. */
  sha: string
  references?: { full: string }
}

/** One file of `GET …/diffs`, only the fields read. */
export type RestDiff = {
  old_path: string
  new_path: string
  new_file: boolean
  renamed_file: boolean
  deleted_file: boolean
  diff: string
  too_large?: boolean
  collapsed?: boolean
}

export type CoverPageSource = {
  /** The MR's project path, for example `acme/api`. */
  projectPath: string
  /** The commit checked out in the Review Workspace: what the page is a snapshot of. */
  headSha: string
  mr: RestMergeRequest
  diffs: RestDiff[]
  /** True when GitLab had more diff pages than were read. */
  diffsTruncated: boolean
  /** What changed since your last review, or null when you haven't reviewed it before. */
  followUp: FollowUp | null
  /**
   * Uploaded images downloaded beside the page: absolute upload URL → path relative to the page.
   * They show as images; other uploads stay links.
   */
  localUploads: Record<string, string>
}

export function renderCoverPage(source: CoverPageSource): string {
  const { mr, diffs } = source
  const reference = mr.references?.full ?? `${source.projectPath}!${mr.iid}`
  const page = [
    `# ${text(mr.title)}`,
    '',
    ...(source.followUp === null ? [] : [...followUpLines(source.followUp, source), '## Description', '']),
    descriptionOf(source),
    '',
    `## Changed files (${diffs.length}${source.diffsTruncated ? ' shown' : ''})`,
    '',
    'To step through the diffs, open Source Control → "Committed on Branch".',
    ...(source.diffsTruncated ? ['', 'The list is cut short: GitLab has more changed files than the page shows.'] : []),
    '',
    '| File | Change | Added | Removed |',
    '| --- | --- | --- | --- |',
    ...diffs.map(fileRow),
    '',
    '---',
    '',
    `A snapshot of ${text(reference)} at commit ${code(source.headSha.slice(0, 8))}: it doesn't change when the merge request does.`,
    '',
    `<!-- orca-review-cover-page head=${source.headSha} -->`,
    ''
  ].join('\n')
  // GitLab already has newer commits than the workspace: the page opens with the callout.
  return withUpdatedCallout(page, mr.sha)
}

// --- Merge request updated (#57) ---------------------------------------------------------------

const CALLOUT_START = '> **Merge request updated.**'
/** Where the callout goes: the line after the title and its blank line. */
const CALLOUT_LINE = 2
const HEAD_MARKER = /^<!-- orca-review-cover-page head=([0-9a-f]+) -->$/m

/** The commit a built page records (its head marker), or null for a page without one. */
export function coverPageHeadOf(page: string): string | null {
  return HEAD_MARKER.exec(page)?.[1] ?? null
}

/** The callout at the top of a page whose workspace is behind the merge request's head. */
function updatedCallout(gitLabHead: string, pageHead: string): string {
  return (
    `${CALLOUT_START} New commits were pushed since this workspace was checked out: ` +
    `GitLab is at ${code(gitLabHead.slice(0, 8))}, the workspace and this page at ${code(pageHead.slice(0, 8))}. ` +
    'Use "Update workspace" on its card in the Review Requests panel to review them.'
  )
}

/**
 * A built page with the "Merge request updated" callout as of `gitLabHead`, the merge request's
 * head the last poll saw: added below the title while the page's recorded head differs, removed
 * once they match. Without the plugin's head marker the page is left as it is.
 */
export function withUpdatedCallout(page: string, gitLabHead: string): string {
  const pageHead = coverPageHeadOf(page)
  if (pageHead === null) return page
  const lines = page.split('\n')
  // The callout and the blank line after it.
  if (lines[CALLOUT_LINE]?.startsWith(CALLOUT_START)) lines.splice(CALLOUT_LINE, 2)
  if (gitLabHead !== pageHead) lines.splice(CALLOUT_LINE, 0, updatedCallout(gitLabHead, pageHead), '')
  return lines.join('\n')
}

function descriptionOf(source: CoverPageSource): string {
  const description = (source.mr.description ?? '').trim()
  return description === '' ? '_No description._' : withUploadLinks(description, uploadBase(source), source.localUploads)
}

// --- Changes since your last review ----------------------------------------------------------

const FILE_CHANGE: Record<FileSince['change'], string> = {
  changed: 'changed',
  added: 'newly changed',
  reverted: 'no longer changed',
  unknown: 'may have changed (GitLab left out its diff)'
}

function followUpLines(followUp: FollowUp, source: CoverPageSource): string[] {
  const base = uploadBase(source)
  const quote = (body: string) => quoted(withUploadLinks(body.trim(), base, source.localUploads))
  const reviewed = followUp.reviewed
  const compare =
    reviewed !== null && followUp.latestVersionId !== null && reviewed.versionId !== followUp.latestVersionId
      ? ` [Compare with the latest version in GitLab](${source.mr.web_url}/diffs?diff_id=${followUp.latestVersionId}&start_sha=${reviewed.headSha}).`
      : ''
  const at = reviewed === null ? '' : ` at commit ${code(reviewed.headSha.slice(0, 8))}`
  const lines = [
    '## Changes since your last review',
    '',
    `You last reviewed this merge request on ${followUp.reviewedAt.slice(0, 10)}${at}.${compare}`,
    ''
  ]

  const files = followUp.files
  lines.push(`### Files changed since then${files === null ? '' : ` (${files.length})`}`, '')
  if (files === null) {
    lines.push("GitLab has no version of the merge request from your last review, so they can't be told.", '')
  } else if (files.length === 0) {
    lines.push('None: no new commits change the merge request.', '')
  } else {
    lines.push(
      "A file is listed when its change differs from the one you reviewed, so a rebase alone doesn't list the target branch's changes.",
      '',
      '| File | Since your last review |',
      '| --- | --- |',
      ...files.map((f) => `| ${code(f.path)} | ${FILE_CHANGE[f.change]} |`),
      ''
    )
  }

  lines.push(`### Responses to your comments (${followUp.threads.length})`, '')
  if (followUp.threads.length === 0) lines.push('No replies, and no open threads of yours.', '')
  for (const thread of followUp.threads) {
    const status = thread.resolvedBy !== null ? `resolved by ${text(thread.resolvedBy)}` : thread.open ? 'open' : null
    const heading = [thread.location === null ? 'General comment' : code(thread.location), status].filter((s) => s !== null)
    lines.push(`#### ${heading.join(' · ')}`, '')
    lines.push(thread.opening.mine ? 'You wrote:' : `${text(thread.opening.author)} wrote:`, '', quote(thread.opening.body), '')
    if (thread.replies.length === 0) lines.push('_No reply since your last note._', '')
    for (const reply of thread.replies) lines.push(`**${text(reply.author)}** replied:`, '', quote(reply.body), '')
  }

  if (followUp.others.length > 0) {
    lines.push(`### Other new comments (${followUp.others.length})`, '')
    for (const note of followUp.others) {
      const where = note.location === null ? '' : ` on ${code(note.location)}`
      lines.push(`**${text(note.author)}**${where}:`, '', quote(note.body), '')
    }
  }
  lines.push('---', '')
  return lines
}

/** Markdown as a blockquote, blank lines included. */
function quoted(markdown: string): string {
  return markdown
    .split('\n')
    .map((line) => (line === '' ? '>' : `> ${line}`))
    .join('\n')
}

// --- Uploads -----------------------------------------------------------------------------------

/** Where uploads resolve: the project's URL and the instance's (with any sub-path install). */
type UploadBase = { project: string; instance: string }

function uploadBase(source: Pick<CoverPageSource, 'mr' | 'projectPath'>): UploadBase {
  const project = source.mr.web_url.replace(/\/-\/merge_requests\/.*$/, '')
  const suffix = `/${source.projectPath}`
  const instance = project.endsWith(suffix) ? project.slice(0, -suffix.length) : new URL(project).origin
  return { project, instance }
}

/** The absolute URL of a GitLab upload, or null when `url` is no upload. */
function uploadUrl(url: string, base: UploadBase): string | null {
  if (url.startsWith(`${base.instance}/`)) return url.includes('/uploads/') ? url : null
  if (!url.startsWith('/') || url.startsWith('//')) return null
  if (url.startsWith('/uploads/')) return `${base.project}${url}`
  if (!url.includes('/uploads/')) return null
  // Already carrying a sub-path install's prefix (`/gitlab/-/project/…`), or relative to it.
  const prefix = new URL(base.instance).pathname.replace(/\/$/, '')
  if (prefix !== '' && url.startsWith(`${prefix}/`)) return `${new URL(base.instance).origin}${url}`
  return `${base.instance}${url}`
}

const MARKDOWN_IMAGE = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)(\{[^}\n]*\})?/g
const MARKDOWN_LINK = /(?<!!)\[([^\]]*)\]\(\s*<?([^)\s>]+)>?((?:\s+(?:"[^"]*"|'[^']*'))?)\s*\)/g
const HTML_IMAGE = /<img\b[^>]*>/gi
/** `[label]: url "title"`, a reference-style link definition. */
const DEFINITION = /^( {0,3}\[([^\]]+)\]:\s*)<?(\S+?)>?(\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/gm
/** `![alt][label]`, `![alt][]` and `![alt]` (shortcut), not followed by `(`. */
const REFERENCE_IMAGE = /!\[([^\]]*)\](?:\[([^\]]*)\])?(?![[(])/g

/**
 * GitLab uploads (`/uploads/<secret>/<file>`) need a GitLab login. An image of one shows the copy
 * downloaded beside the page (`local`); without one it becomes a link to it (`[Image: alt](…)`).
 * A relative link to one becomes absolute. Other images stay, and so does anything in a fenced
 * code block or a code span.
 */
function withUploadLinks(markdown: string, base: UploadBase, local: Record<string, string>): string {
  const uploadLabels = new Map<string, string>()
  for (const match of markdown.matchAll(DEFINITION)) {
    const absolute = uploadUrl(match[3]!, base)
    if (absolute !== null) uploadLabels.set(normalizeLabel(match[2]!), absolute)
  }
  const image = (alt: string, absolute: string) =>
    local[absolute] !== undefined ? `![${alt}](${local[absolute]})` : `[${imageLabel(alt, absolute)}](${absolute})`
  return outsideCode(markdown, (prose) =>
    prose
      .replace(DEFINITION, (whole, start: string, _label: string, url: string, title: string | undefined) => {
        const absolute = uploadUrl(url, base)
        return absolute === null ? whole : `${start}${absolute}${title ?? ''}`
      })
      .replace(MARKDOWN_IMAGE, (whole, alt: string, url: string) => {
        const absolute = uploadUrl(url, base)
        return absolute === null ? whole : image(alt, absolute)
      })
      .replace(REFERENCE_IMAGE, (whole, alt: string, label: string | undefined) => {
        const key = normalizeLabel(label === undefined || label === '' ? alt : label)
        const absolute = uploadLabels.get(key)
        if (absolute === undefined) return whole
        if (local[absolute] !== undefined) return image(alt, absolute)
        return `[Image: ${alt}][${label === undefined || label === '' ? alt : label}]`
      })
      .replace(MARKDOWN_LINK, (whole, label: string, url: string, title: string) => {
        const absolute = uploadUrl(url, base)
        return absolute === null ? whole : `[${label}](${absolute}${title})`
      })
      .replace(HTML_IMAGE, (tag) => {
        const src = attribute(tag, 'src')
        const absolute = src === null ? null : uploadUrl(src, base)
        return absolute === null ? tag : image(attribute(tag, 'alt') ?? '', absolute)
      })
  )
}

/** An uploaded image to download: its absolute URL, the REST path that serves it, and where it goes. */
export type ImageUpload = { url: string; apiPath: string; localPath: string }

/**
 * The uploaded images that `markdowns` show (not links to uploads), outside code: those the
 * project uploads API serves, each once. `localPath` is relative to the page's folder.
 */
export function imageUploadsOf(source: Pick<CoverPageSource, 'mr' | 'projectPath'>, markdowns: string[]): ImageUpload[] {
  const base = uploadBase(source)
  const found = new Map<string, ImageUpload>()
  const add = (url: string | null) => {
    const absolute = url === null ? null : uploadUrl(url, base)
    if (absolute === null || found.has(absolute)) return
    const upload = imageUploadOf(absolute, base, source.projectPath)
    if (upload !== null) found.set(absolute, upload)
  }
  for (const markdown of markdowns) {
    const definitions = new Map<string, string>()
    for (const match of markdown.matchAll(DEFINITION)) definitions.set(normalizeLabel(match[2]!), match[3]!)
    outsideCode(markdown, (prose) => {
      for (const match of prose.matchAll(MARKDOWN_IMAGE)) add(match[2]!)
      for (const match of prose.matchAll(REFERENCE_IMAGE)) {
        add(definitions.get(normalizeLabel(match[2] === undefined || match[2] === '' ? match[1]! : match[2])) ?? null)
      }
      for (const match of prose.matchAll(HTML_IMAGE)) add(attribute(match[0], 'src'))
      return prose
    })
  }
  return [...found.values()]
}

/** The project upload at `absolute`, or null for one the project API doesn't serve (a group's). */
function imageUploadOf(absolute: string, base: UploadBase, projectPath: string): ImageUpload | null {
  const inProject = absolute.startsWith(`${base.project}/uploads/`)
  const byId = /\/-\/project\/(\d+)\/uploads\//.exec(absolute)
  if (!inProject && byId === null) return null
  const m = /\/uploads\/([0-9a-zA-Z]{16,64})\/([^/?#]+)$/.exec(absolute)
  if (m === null) return null
  const [, secret, file] = m as unknown as [string, string, string]
  let name: string
  try {
    name = decodeURIComponent(file)
  } catch {
    name = file
  }
  // The name comes from the description: no folders, no hidden files, plain characters only.
  const safe = name.replace(/[^\w.-]/g, '_').replace(/^\.+/, '_')
  if (safe === '') return null
  const project = inProject ? encodeURIComponent(projectPath) : byId![1]!
  return {
    url: absolute,
    apiPath: `/projects/${project}/uploads/${secret}/${encodeURIComponent(name)}`,
    localPath: `uploads/${secret}/${safe}`
  }
}

function imageLabel(alt: string, url: string): string {
  if (alt.trim() !== '') return `Image: ${alt.trim()}`
  const name = url.split('/').at(-1) ?? 'image'
  try {
    return `Image: ${decodeURIComponent(name)}`
  } catch {
    return `Image: ${name}`
  }
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)
  return match === null ? null : (match[1] ?? match[2] ?? null)
}

function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Applies `rewrite` to the text outside fenced code blocks and code spans. */
function outsideCode(markdown: string, rewrite: (prose: string) => string): string {
  const out: string[] = []
  let prose: string[] = []
  let fence: string | null = null
  const flush = () => {
    if (prose.length === 0) return
    out.push(withoutCodeSpans(prose.join('\n'), rewrite))
    prose = []
  }
  for (const line of markdown.split('\n')) {
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence === null && opener !== undefined) {
      flush()
      fence = opener
      out.push(line)
    } else if (fence !== null) {
      out.push(line)
      if (line.trim().startsWith(fence[0]!.repeat(fence.length)) && line.trim().replace(/[`~]/g, '') === '') fence = null
    } else {
      prose.push(line)
    }
  }
  flush()
  return out.join('\n')
}

function withoutCodeSpans(prose: string, rewrite: (text: string) => string): string {
  const parts = prose.split(/(`+[^`]*?`+)/g)
  return parts.map((part, i) => (i % 2 === 1 ? part : rewrite(part))).join('')
}

// --- Changed files -----------------------------------------------------------------------------

/** A row of the changed-file list. No links: plugins can't open a per-file branch diff. */
function fileRow(diff: RestDiff): string {
  const path = diff.renamed_file ? `${code(diff.old_path)} → ${code(diff.new_path)}` : code(diff.new_path)
  const change = diff.new_file ? 'added' : diff.deleted_file ? 'deleted' : diff.renamed_file ? 'renamed' : 'modified'
  const counts = countsOf(diff)
  return counts === null ? `| ${path} | ${change} | ? | ? |` : `| ${path} | ${change} | +${counts.added} | -${counts.removed} |`
}

/** Added and removed lines, or null when GitLab's answer doesn't tell (too large, binary…). */
function countsOf(diff: RestDiff): { added: number; removed: number } | null {
  if (diff.too_large || diff.collapsed || /^Binary files .* differ\s*$/.test(diff.diff)) return null
  if (diff.diff === '') {
    // An empty file added or deleted, or a pure rename, has no diff; anything else is unknown.
    return diff.new_file || diff.deleted_file || diff.renamed_file ? { added: 0, removed: 0 } : null
  }
  // GitLab's `diff` starts at the first hunk (no ---/+++ header), so every +/- line counts.
  const lines = diff.diff.split('\n')
  return { added: lines.filter((l) => l.startsWith('+')).length, removed: lines.filter((l) => l.startsWith('-')).length }
}

// --- Escaping ----------------------------------------------------------------------------------

/** Plain text with Markdown's special characters escaped. */
function text(value: string): string {
  return value.replace(/[\\`*_[\]<>#]/g, (c) => `\\${c}`).replace(/\n/g, ' ')
}

/** Inline code that survives a table cell: a fence longer than any backtick run inside. */
function code(value: string): string {
  const longest = Math.max(0, ...(value.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  const padded = longest > 0 ? ` ${value} ` : value
  return `${fence}${cell(padded)}${fence}`
}

/** Text that can't break out of a table cell. */
function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, ' ')
}
