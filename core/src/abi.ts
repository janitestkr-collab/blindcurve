import { createHash } from 'node:crypto'

export type Hex = `0x${string}`
export const CHAIN = 56n
export const UNIT = 10n ** 18n
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}
export function hex(data: Uint8Array): Hex {
  return `0x${Buffer.from(data).toString('hex')}`
}
export function bytes(value: string, size: number): Buffer {
  check(typeof value === 'string' && value.length === size * 2 + 2 &&
    /^0x[0-9a-fA-F]+$/.test(value), 'invalid hex length or characters')
  return Buffer.from(value.slice(2), 'hex')
}
export function address(value: Hex): Hex {
  const b = bytes(value, 20)
  check(b.some(v => v !== 0), 'zero address')
  return hex(b)
}
export function uint(value: bigint): Buffer {
  check(typeof value === 'bigint' && value >= 0n && value < (1n << 256n), 'uint256 overflow')
  return Buffer.from(value.toString(16).padStart(64, '0'), 'hex')
}
export function abi(...fields: (Hex | bigint)[]): Buffer {
  return Buffer.concat(fields.map(f => typeof f === 'bigint' ? uint(f) :
    f.length === 42 ? Buffer.concat([Buffer.alloc(12), bytes(f, 20)]) : bytes(f, 32)))
}
export const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')

// Keccak-f[1600], lane index x + 5*y. Ethereum uses suffix 0x01, unlike SHA3.
const RC = [
  0x1n,0x8082n,0x800000000000808an,0x8000000080008000n,0x808bn,0x80000001n,
  0x8000000080008081n,0x8000000000008009n,0x8an,0x88n,0x80008009n,0x8000000an,
  0x8000808bn,0x800000000000008bn,0x8000000000008089n,0x8000000000008003n,
  0x8000000000008002n,0x8000000000000080n,0x800an,0x800000008000000an,
  0x8000000080008081n,0x8000000000008080n,0x80000001n,0x8000000080008008n
]
const R = [0n,1n,62n,28n,27n,36n,44n,6n,55n,20n,3n,10n,43n,25n,39n,
  41n,45n,15n,21n,8n,18n,2n,61n,56n,14n]
const rot = (v: bigint, s: bigint) => BigInt.asUintN(64, (v << s) | (v >> (64n - s)))
export function keccak(data: Uint8Array): Hex {
  const padded = Buffer.alloc((Math.floor(data.length / 136) + 1) * 136)
  padded.set(data)
  padded[data.length] = 1
  padded[padded.length - 1] |= 128
  const a = Array<bigint>(25).fill(0n)
  const c: bigint[] = [], b: bigint[] = []
  for (let offset = 0; offset < padded.length; offset += 136) {
    for (let i = 0; i < 17; i++) a[i] ^= padded.readBigUInt64LE(offset + i * 8)
    for (const rc of RC) {
      for (let x = 0; x < 5; x++) c[x] = a[x]^a[x+5]^a[x+10]^a[x+15]^a[x+20]
      for (let x = 0; x < 5; x++) {
        const d = c[(x+4)%5] ^ rot(c[(x+1)%5], 1n)
        for (let y = 0; y < 5; y++) {
          const i = x + 5*y
          b[y + 5*((2*x+3*y)%5)] = rot(a[i]^d, R[i])
        }
      }
      for (let j = 0; j < 25; j += 5) {
        for (let x = 0; x < 5; x++) a[j+x] = b[j+x] ^ (~b[j+(x+1)%5] & b[j+(x+2)%5])
      }
      a[0] ^= rc
    }
  }
  const out = Buffer.alloc(32)
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(a[i], i*8)
  return hex(out)
}
export const label = (s: string) => keccak(Buffer.from(s, 'utf8'))

// Schema uses ASCII keys, safe integer counts and base-10 strings for BigInt.
export function canonical(value: unknown): string {
  if (typeof value === 'bigint') return JSON.stringify(value.toString())
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      Number.isSafeInteger(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  check(typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype, 'non-canonical value')
  return '{' + Object.keys(value).sort().map(k =>
    JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k])).join(',') + '}'
}
