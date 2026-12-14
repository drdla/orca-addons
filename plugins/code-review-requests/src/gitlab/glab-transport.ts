// The glab GitLabTransport (#8, #20): every call is one `glab api --hostname <host> --include`
// run, spawned by absolute path. `--include` puts the HTTP status line and headers before the
// body on stdout, which is how failures are told apart (glab itself only exits 1).
import { GitLabError, type GitLabTransport, type HttpMethod, type Json } from '../seams/gitlab'
import { errorTextOf, parseBody, retryAfter } from './http-response'

/** One finished glab run. Rejects only when glab could not be started (errno error). */
export type GlabRun = { exitCode: number; stdout: string; stderr: string }
export type RunGlab = (file: string, args: string[], stdin: string | undefined) => Promise<GlabRun>
/** A glab run whose stdout is kept as bytes, for a file download. */
export type GlabBytesRun = { exitCode: number; stdout: Uint8Array; stderr: string }
export type RunGlabBytes = (file: string, args: string[]) => Promise<GlabBytesRun>

export type GlabTransportOptions = {
  /** Host name only, as passed to `--hostname`. */
  host: string
  run: RunGlab
  /** Runs glab for download(); without it, download() fails. */
  runBytes?: RunGlabBytes
  /** The absolute path of glab, or null when it isn't installed. Called on first use. */
  locate: () => string | null
}

type Response = { status: number; body: unknown }

export function createGlabTransport(options: GlabTransportOptions): GitLabTransport {
  const { host, run, locate } = options

  /** Runs glab by absolute path, mapping a failure to start it. */
  async function spawn<R>(start: (glab: string) => Promise<R>): Promise<R> {
    const glab = locate()
    if (!glab) throw glabNotFound()
    try {
      return await start(glab)
    } catch (e) {
      if ((e as { code?: unknown }).code === 'ENOENT') throw glabNotFound()
      throw new GitLabError('needs-you', `glab could not run: ${(e as Error).message}`)
    }
  }

  async function call(endpoint: string, method: HttpMethod, body: Json | undefined): Promise<Response> {
    const args = ['api', '--hostname', host, '--include', '--method', method, endpoint]
    if (body !== undefined) args.push('-H', 'Content-Type: application/json', '--input', '-')
    const stdin = body === undefined ? undefined : JSON.stringify(body)
    const result: GlabRun = await spawn((glab) => run(glab, args, stdin))
    const response = splitIncluded(result.stdout)
    if (!response) throw new GitLabError('transient', `glab got no response from ${host}: ${oneLine(result.stderr)}`)
    const parsed = parseBody(response.body)
    const { status } = response
    if (status >= 200 && status < 300) return { status, body: parsed }
    throw failure(status, response.headers, parsed, result.stderr)
  }

  /** The GitLabError for a non-2xx answer. */
  function failure(status: number, headers: Map<string, string>, parsed: unknown, stderr: string): GitLabError {
    const message = `${host}: ${errorTextOf(parsed) ?? oneLine(stderr)}`
    if (status === 401) {
      return new GitLabError('needs-you', `${message}. Run \`glab auth login --hostname ${host}\`.`, {
        status,
        reason: 'logged-out'
      })
    }
    if (status === 429 || status >= 500) {
      const retryAfterMs = retryAfter((name) => headers.get(name))
      return new GitLabError('transient', message, { status, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) })
    }
    return new GitLabError('rejected', message, { status })
  }

  return {
    async graphql<T>(query: string, variables: Record<string, Json> = {}): Promise<T> {
      const { status, body } = await call('graphql', 'POST', { query, variables })
      const { data, errors } = (body ?? {}) as { data?: T; errors?: { message: string }[] }
      if (errors?.length) {
        throw new GitLabError('rejected', errors.map((e) => e.message).join('; '), { status })
      }
      return data as T
    },
    async rest<T>(method: HttpMethod, path: string, body?: Json): Promise<T> {
      return (await call(path, method, body)).body as T
    },
    async download(path: string): Promise<Uint8Array> {
      const runBytes = options.runBytes
      if (!runBytes) throw new GitLabError('rejected', 'This glab connection cannot download files.')
      const args = ['api', '--hostname', host, '--include', '--method', 'GET', path]
      const result = await spawn((glab) => runBytes(glab, args))
      const end = headEnd(result.stdout)
      const response = end === null ? null : splitIncluded(new TextDecoder('latin1').decode(result.stdout.subarray(0, end.start)))
      if (end === null || response === null) {
        throw new GitLabError('transient', `glab got no response from ${host}: ${oneLine(result.stderr)}`)
      }
      const bytes = result.stdout.subarray(end.bodyStart)
      const { status } = response
      if (status >= 200 && status < 300) return bytes
      throw failure(status, response.headers, parseBody(new TextDecoder().decode(bytes)), result.stderr)
    }
  }
}

/** Where `--include` output's headers end (`\r\n\r\n` or `\n\n`) and the body starts. */
function headEnd(stdout: Uint8Array): { start: number; bodyStart: number } | null {
  for (let i = 0; i < stdout.length - 1; i++) {
    if (stdout[i] !== 10) continue
    if (stdout[i + 1] === 10) return { start: i, bodyStart: i + 2 }
    if (stdout[i + 1] === 13 && stdout[i + 2] === 10) return { start: i, bodyStart: i + 3 }
  }
  return null
}

/**
 * Finds glab by absolute path. The "glab path" setting wins when set (null when it isn't
 * executable: glab is missing). Otherwise: a worker forked early after a Dock launch has only
 * Orca's seeded PATH, without the user's shell additions (research #2), so the usual install
 * folders are tried after PATH. Relative PATH entries are skipped.
 */
export function locateGlab(
  env: { PATH?: string; HOME?: string },
  isExecutable: (path: string) => boolean,
  configured: string | null = null
): string | null {
  if (configured !== null) return isExecutable(configured) ? configured : null
  const dirs = [
    ...(env.PATH ?? '').split(':'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    ...(env.HOME ? [`${env.HOME}/.local/bin`] : [])
  ]
  for (const dir of dirs) {
    if (!dir.startsWith('/')) continue
    const candidate = `${dir.replace(/\/+$/, '')}/glab`
    if (isExecutable(candidate)) return candidate
  }
  return null
}

function glabNotFound(): GitLabError {
  return new GitLabError(
    'needs-you',
    'glab not found. Install it (brew install glab) and run `glab auth login`, or set "glab path" in Settings.',
    { reason: 'glab-missing' }
  )
}

type Included ={ status: number; headers: Map<string, string>; body: string }

/** Reads `--include` output: `HTTP/2.0 200 OK\n`, `Name: value\r\n` lines, `\r\n`, body. */
function splitIncluded(stdout: string): Included | null {
  const statusLine = /^HTTP\/[\d.]+ (\d{3})/.exec(stdout)
  if (!statusLine) return null
  const separator = /\r?\n\r?\n/.exec(stdout)
  const head = separator ? stdout.slice(0, separator.index) : stdout
  const headers = new Map<string, string>()
  for (const line of head.split(/\r?\n/).slice(1)) {
    const colon = line.indexOf(':')
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim())
  }
  return {
    status: Number(statusLine[1]),
    headers,
    body: separator ? stdout.slice(separator.index + separator[0].length) : ''
  }
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim() || 'glab failed without output'
}
