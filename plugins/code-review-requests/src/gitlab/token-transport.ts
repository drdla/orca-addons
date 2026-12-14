// The token GitLabTransport (#8, #25): HTTPS straight from the worker with a personal access token
// in the PRIVATE-TOKEN header. A stored token for the configured host means this transport is
// used; a 401 is "token rejected" (Needs you) and never falls back to glab.
//
// The token must never reach a message, a log or the panel: every error text passes redact().
import { GitLabError, type GitLabTransport, type HttpMethod, type Json } from '../seams/gitlab'
import { errorTextOf, parseBody, redact, retryAfter } from './http-response'

export type FetchInit = { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }
export type FetchResponse = {
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
  arrayBuffer(): Promise<ArrayBuffer>
}
/** The slice of `fetch` the transport uses; the real global fetch fits it. */
export type HttpFetch = (url: string, init: FetchInit) => Promise<FetchResponse>

export type TokenTransportOptions = {
  /** Host name only, as in GitLabConnection. */
  host: string
  token: string
  fetch: HttpFetch
  /** Per-request timeout; default 45 s, like a glab run. */
  timeoutMs?: number
}

export function createTokenTransport(options: TokenTransportOptions): GitLabTransport {
  const { host, token, fetch } = options
  const timeoutMs = options.timeoutMs ?? 45_000
  const fail = (kind: GitLabError['kind'], message: string, details: ConstructorParameters<typeof GitLabError>[2] = {}) =>
    new GitLabError(kind, redact(message, token), details)

  /** Sends the request and reads its body with `read`; no answer at all is transient. */
  async function exchange<B>(
    url: string,
    method: HttpMethod,
    body: Json | undefined,
    read: (response: FetchResponse) => Promise<B>
  ): Promise<{ response: FetchResponse; content: B }> {
    const headers: Record<string, string> = { 'PRIVATE-TOKEN': token, Accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    try {
      const response = await fetch(url, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs)
      })
      return { response, content: await read(response) }
    } catch (e) {
      throw fail('transient', `No response from ${host}: ${describe(e)}`)
    }
  }

  async function call(url: string, method: HttpMethod, body: Json | undefined): Promise<{ status: number; body: unknown }> {
    const { response, content } = await exchange(url, method, body, (r) => r.text())
    const parsed = parseBody(content)
    const { status } = response
    if (status >= 200 && status < 300) return { status, body: parsed }
    throw failure(response, parsed)
  }

  /** The GitLabError for a non-2xx answer. */
  function failure(response: FetchResponse, parsed: unknown): GitLabError {
    const { status } = response
    const message = `${host}: ${errorTextOf(parsed) ?? `HTTP ${status}`}`
    if (status === 401) {
      return fail('needs-you', `${message}. The token was rejected (expired or revoked).`, { status, reason: 'token-rejected' })
    }
    if (status === 429 || status >= 500) {
      const retryAfterMs = retryAfter((name) => response.headers.get(name) ?? undefined)
      return fail('transient', message, { status, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) })
    }
    return fail('rejected', message, { status })
  }

  return {
    async graphql<T>(query: string, variables: Record<string, Json> = {}): Promise<T> {
      const { status, body } = await call(`https://${host}/api/graphql`, 'POST', { query, variables })
      const { data, errors } = (body ?? {}) as { data?: T; errors?: { message: string }[] }
      if (errors?.length) throw fail('rejected', errors.map((e) => e.message).join('; '), { status })
      return data as T
    },
    async rest<T>(method: HttpMethod, path: string, body?: Json): Promise<T> {
      return (await call(`https://${host}/api/v4${path}`, method, body)).body as T
    },
    async download(path: string): Promise<Uint8Array> {
      const { response, content } = await exchange(`https://${host}/api/v4${path}`, 'GET', undefined, (r) => r.arrayBuffer())
      const bytes = new Uint8Array(content)
      if (response.status >= 200 && response.status < 300) return bytes
      throw failure(response, parseBody(new TextDecoder().decode(bytes)))
    }
  }
}

/** A fetch failure's message plus its cause (Node's fetch hides ENOTFOUND etc. in `cause`). */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const cause = (error as { cause?: unknown }).cause
  const causeText = cause instanceof Error ? cause.message : cause === undefined ? '' : String(cause)
  return causeText && !error.message.includes(causeText) ? `${error.message} (${causeText})` : error.message
}
