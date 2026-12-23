interface Buffer extends Uint8Array {
  toString(encoding?: string, start?: number, end?: number): string;
  readUInt16LE(offset?: number): number;
  readUInt32LE(offset?: number): number;
  writeUInt16LE(value: number, offset?: number): number;
  writeUInt32LE(value: number, offset?: number): number;
  subarray(start?: number, end?: number): Buffer;
}

declare const Buffer: {
  from(value: string, encoding?: string): Buffer;
  from(value: Uint8Array): Buffer;
  alloc(size: number): Buffer;
  concat(list: ReadonlyArray<Uint8Array>): Buffer;
};

declare module "node:crypto" {
  interface Hash {
    update(data: string | Uint8Array, inputEncoding?: string): Hash;
    digest(encoding: "hex"): string;
  }
  export function createHash(algorithm: string): Hash;
  export function randomUUID(): string;
}

declare module "node:fs" {
  export function mkdirSync(path: string, options?: { recursive?: boolean }): string | undefined;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
}

declare module "node:os" {
  export function tmpdir(): string;
}

declare module "node:path" {
  export function dirname(path: string): string;
  export function join(...paths: string[]): string;
}

declare module "node:sqlite" {
  export interface StatementSync {
    get(...params: Array<string | number | null | bigint | Uint8Array>): unknown;
    all(...params: Array<string | number | null | bigint | Uint8Array>): unknown[];
    run(...params: Array<string | number | null | bigint | Uint8Array>): { changes: number; lastInsertRowid: number | bigint };
  }
  export class DatabaseSync {
    constructor(location: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}

declare module "node:zlib" {
  export function inflateRawSync(buffer: Uint8Array, options?: { maxOutputLength?: number }): Buffer;
  export function deflateRawSync(buffer: Uint8Array, options?: { level?: number }): Buffer;
}

declare module "node:test" {
  export function describe(name: string, fn: () => void | Promise<void>): void;
  export function it(name: string, fn: () => void | Promise<void>): void;
}

declare module "node:assert/strict" {
  interface AssertFn {
    (value: unknown, message?: string): asserts value;
    ok(value: unknown, message?: string): asserts value;
    equal<T>(actual: T, expected: T, message?: string): void;
    notEqual<T>(actual: T, expected: T, message?: string): void;
    deepEqual<T>(actual: T, expected: T, message?: string): void;
    throws(fn: () => unknown, pattern?: RegExp | string): void;
  }
  const assert: AssertFn;
  export default assert;
}
