import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { abi, address, bytes, check, hex, label, type Hex } from './abi.js'
import { domain, eligibility, settlementLeaf, tree, verify } from './identity.js'
import type { Fill, Launch, Ticket } from './curve.js'

export interface Envelope { commitment: Hex; iv: Hex; ciphertext: Hex; tag: Hex }
export const viewKey = () => randomBytes(32)
function context(l: Launch, commitment: Hex, key: Uint8Array) {
  check(key.length === 32, 'expected 256-bit view key')
  const aad = Buffer.concat([abi(label('BlindCurve.Audit.v1')),domain(l),
    bytes(l.root,32),abi(l.capWei),bytes(commitment,32)])
  return {aad, derived:hkdfSync('sha256',key,bytes(l.launchId,32),aad,32)}
}
export function seal(l: Launch, fill: Fill, key: Uint8Array): Envelope {
  check(fill.saltHash, 'no reveal')
  bytes(fill.saltHash,32)
  const {aad,derived} = context(l,fill.commitment,key)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm',derived,iv)
  cipher.setAAD(aad)
  const ok = fill.amountWei <= l.capWei && fill.amountWei <= fill.capWei
  const plain = abi(address(fill.bidder),fill.amountWei,ok ? 1n : 0n,fill.saltHash,fill.tokenAtoms)
  const ciphertext = Buffer.concat([cipher.update(plain),cipher.final()])
  return {commitment:fill.commitment,iv:hex(iv),ciphertext:hex(ciphertext),tag:hex(cipher.getAuthTag())}
}
export function open(l: Launch, e: Envelope, key: Uint8Array) {
  const {aad,derived} = context(l,e.commitment,key)
  const decipher = createDecipheriv('aes-256-gcm',derived,bytes(e.iv,12))
  decipher.setAAD(aad)
  decipher.setAuthTag(bytes(e.tag,16))
  const plain = Buffer.concat([decipher.update(bytes(e.ciphertext,160)),decipher.final()])
  const word = (i: number) => hex(plain.subarray(i*32,i*32+32))
  check(!plain.subarray(0,12).some(v => v) && BigInt(word(2)) <= 1n, 'invalid audit encoding')
  return {bidder:address(hex(plain.subarray(12,32))),amountWei:BigInt(word(1)),
    capOk:BigInt(word(2)) === 1n,saltHash:word(3),tokenAtoms:BigInt(word(4))}
}

export interface Receipt {
  settlementRoot: Hex | null
  collectedWei: bigint
  tokensOut: bigint
  revealedCount: number
}
// The auditor receives a private eligibility roster and an independently pinned receipt.
export function audit(l: Launch, receipt: Receipt, tickets: readonly Ticket[],
  envelopes: readonly Envelope[], key: Uint8Array) {
  check(envelopes.length === receipt.revealedCount, 'missing disclosure')
  const roster = new Map(tickets.map(t => [address(t.bidder),t]))
  check(roster.size === tickets.length, 'duplicate member')
  const seen = new Set<Hex>()
  let paid = 0n, tokens = 0n
  const leaves = envelopes.map(e => {
    const r = open(l,e,key)
    const t = roster.get(r.bidder)
    check(t && !seen.has(r.bidder) && hex(bytes(t.commitment,32)) === e.commitment, 'invalid audit roster')
    seen.add(r.bidder)
    check(verify(l.root,eligibility(l,t),t.proof), 'invalid eligibility proof')
    check(r.capOk && r.amountWei <= t.capWei && r.amountWei <= l.capWei &&
      r.amountWei <= t.depositWei, 'audit cap violation')
    paid += r.amountWei
    tokens += r.tokenAtoms
    return settlementLeaf(l,e.commitment,r.bidder,r.amountWei,r.tokenAtoms,r.saltHash)
  })
  check((leaves.length ? tree(leaves).root : null) === receipt.settlementRoot &&
    paid === receipt.collectedWei && tokens === receipt.tokensOut, 'settlement mismatch')
  return seen.size
}
