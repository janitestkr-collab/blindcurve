export type Hex = `0x${string}`

export const CHAIN_ID = 56n
export const UNIT = 10n ** 18n

// Pure-JS Ethereum Keccak-256 (0x01 padding, identical to core/src/abi.ts)
const KECCAK_RC: readonly bigint[] = [
  0x1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n,
  0x808bn, 0x80000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x8an, 0x88n, 0x80008009n, 0x8000000an,
  0x8000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x80000001n, 0x8000000080008008n,
]

const KECCAK_R: readonly bigint[] = [
  0n, 1n, 62n, 28n, 27n, 36n, 44n, 6n, 55n, 20n, 3n, 10n, 43n, 25n, 39n,
  41n, 45n, 15n, 21n, 8n, 18n, 2n, 61n, 56n, 14n,
]

function rotl64(v: bigint, s: bigint): bigint {
  return BigInt.asUintN(64, (v << s) | (v >> (64n - s)))
}

export function bytesToHex(data: Uint8Array): Hex {
  let out = '0x'
  for (let i = 0; i < data.length; i++) {
    out += data[i].toString(16).padStart(2, '0')
  }
  return out as Hex
}

export function hexToBytes(value: string, expectedSize: number): Uint8Array {
  if (
    typeof value !== 'string' ||
    value.length !== expectedSize * 2 + 2 ||
    !/^0x[0-9a-fA-F]+$/.test(value)
  ) {
    throw new Error('Invalid hex byte sequence')
  }
  const out = new Uint8Array(expectedSize)
  for (let i = 0; i < expectedSize; i++) {
    out[i] = parseInt(value.slice(2 + i * 2, 4 + i * 2), 16)
  }
  return out
}

export function uint256Bytes(value: bigint): Uint8Array {
  if (typeof value !== 'bigint' || value < 0n || value >= 1n << 256n) {
    throw new Error('uint256 out of bounds')
  }
  const hex = value.toString(16).padStart(64, '0')
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function abiEncodeStatic(...fields: readonly (Hex | bigint)[]): Uint8Array {
  const out = new Uint8Array(fields.length * 32)
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]
    const offset = i * 32
    if (typeof f === 'bigint') {
      out.set(uint256Bytes(f), offset)
    } else if (f.length === 42) {
      out.set(hexToBytes(f, 20), offset + 12)
    } else {
      out.set(hexToBytes(f, 32), offset)
    }
  }
  return out
}

export function keccak256(data: Uint8Array): Hex {
  const paddedLen = (Math.floor(data.length / 136) + 1) * 136
  const padded = new Uint8Array(paddedLen)
  padded.set(data)
  padded[data.length] = 0x01
  padded[paddedLen - 1] |= 0x80

  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength)
  const a = new Array<bigint>(25).fill(0n)
  const c = new Array<bigint>(5).fill(0n)
  const b = new Array<bigint>(25).fill(0n)

  for (let offset = 0; offset < paddedLen; offset += 136) {
    for (let i = 0; i < 17; i++) {
      a[i] ^= view.getBigUint64(offset + i * 8, true)
    }
    for (const rc of KECCAK_RC) {
      for (let x = 0; x < 5; x++) {
        c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20]
      }
      for (let x = 0; x < 5; x++) {
        const d = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1n)
        for (let y = 0; y < 5; y++) {
          const idx = x + 5 * y
          b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl64(a[idx] ^ d, KECCAK_R[idx])
        }
      }
      for (let j = 0; j < 25; j += 5) {
        for (let x = 0; x < 5; x++) {
          a[j + x] = b[j + x] ^ (~b[j + ((x + 1) % 5)] & b[j + ((x + 2) % 5)])
        }
      }
      a[0] ^= rc
    }
  }

  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  for (let i = 0; i < 4; i++) {
    outView.setBigUint64(i * 8, a[i], true)
  }
  return bytesToHex(out)
}

export function keccakLabel(text: string): Hex {
  return keccak256(new TextEncoder().encode(text))
}

export function computeSealedCommitment(params: {
  launchId: Hex
  bidder: Hex
  maxBnbWei: bigint
  maxPriceWei: bigint
  salt: Hex
  epoch: bigint
}): Hex {
  if (params.maxBnbWei <= 0n || params.maxPriceWei <= 0n) {
    throw new Error('Bid amount and price limit must be positive')
  }
  const encoded = abiEncodeStatic(
    CHAIN_ID,
    params.launchId,
    params.bidder,
    params.maxBnbWei,
    params.maxPriceWei,
    params.salt,
    params.epoch
  )
  return keccak256(encoded)
}

export function generateRandomBytes32(): Hex {
  const buf = new Uint8Array(32)
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(buf)
  } else {
    throw new Error('Web Crypto CSPRNG unavailable')
  }
  return bytesToHex(buf)
}

// Pure-JS SHA-256 fallback for environments where crypto.subtle is restricted (e.g. non-HTTPS local preview)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function sha256Sync(bytes: Uint8Array): string {
  const bitLen = BigInt(bytes.length) * 8n
  const withOne = bytes.length + 1
  const padLen = ((56 - (withOne % 64)) + 64) % 64
  const totalLen = withOne + padLen + 8
  const buf = new Uint8Array(totalLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setBigUint64(totalLen - 8, bitLen, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let i = 0; i < totalLen; i += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = view.getUint32(i + t * 4, false)
    }
    for (let t = 16; t < 64; t++) {
      const s0 = ((w[t - 15] >>> 7) | (w[t - 15] << 25)) ^ ((w[t - 15] >>> 18) | (w[t - 15] << 14)) ^ (w[t - 15] >>> 3)
      const s1 = ((w[t - 2] >>> 17) | (w[t - 2] << 15)) ^ ((w[t - 2] >>> 19) | (w[t - 2] << 13)) ^ (w[t - 2] >>> 10)
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[t] + w[t]) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g; g = f; f = e; e = (d + temp1) >>> 0
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('')
}

export async function sha256Hex(rawText: string): Promise<string> {
  const encoded = new TextEncoder().encode(rawText)
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded)
      const arr = new Uint8Array(digest)
      let hex = ''
      for (let i = 0; i < arr.length; i++) {
        hex += arr[i].toString(16).padStart(2, '0')
      }
      return hex
    } catch {
      return sha256Sync(encoded)
    }
  }
  return sha256Sync(encoded)
}

export interface MonotonicGuard {
  next(): number
  isCurrent(seq: number): boolean
  invalidate(): void
}

export function createMonotonicGuard(): MonotonicGuard {
  let current = 0
  return {
    next() {
      current += 1
      return current
    },
    isCurrent(seq: number) {
      return seq === current
    },
    invalidate() {
      current += 1
    },
  }
}
