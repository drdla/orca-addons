// Files in memory, by absolute path. failNext() makes the next read or write fail.
import type { Files } from '../seams/files'

export class FakeFiles implements Files {
  /** Every path read, in order. */
  readonly reads: string[] = []
  /** Every path written, in order. */
  readonly writes: string[] = []
  #files = new Map<string, string>()
  #bytes = new Map<string, Uint8Array>()
  #failures: Error[] = []

  write(path: string, text: string): void {
    this.#files.set(path, text)
  }

  delete(path: string): void {
    this.#files.delete(path)
  }

  failNext(...errors: Error[]): void {
    this.#failures.push(...errors)
  }

  async readText(path: string): Promise<string | null> {
    this.reads.push(path)
    const failure = this.#failures.shift()
    if (failure) throw failure
    return this.#files.get(path) ?? null
  }

  /** The file's text now, without counting as a read. */
  peek(path: string): string | null {
    return this.#files.get(path) ?? null
  }

  /** The bytes written to the file by writeBytes, without counting as a read. */
  peekBytes(path: string): Uint8Array | null {
    return this.#bytes.get(path) ?? null
  }

  async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    this.writes.push(path)
    const failure = this.#failures.shift()
    if (failure) throw failure
    this.#bytes.set(path, bytes)
  }

  async writeText(path: string, text: string): Promise<void> {
    this.writes.push(path)
    const failure = this.#failures.shift()
    if (failure) throw failure
    this.#files.set(path, text)
  }
}
