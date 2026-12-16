import { abi, address, bytes, CHAIN, check, hex, keccak, label, uint, type Hex } from './abi.js'
import { randomBytes } from 'node:crypto'

export interface Domain { launchId: Hex; epoch: bigint }
export interface Member { bidder: Hex; capWei: bigint }
export interface Bid { bidder: Hex; maxBnbWei: bigint; maxPriceWei: bigint; salt: Hex }
export const freshSalt = () => hex(randomBytes(32))
export function domain(d: Domain) {
  bytes(d.launchId, 32)
  return abi(CHAIN, d.launchId, d.epoch)
}
export function commit(d: Domain, b: Bid) {
  domain(d)
  bytes(b.salt, 32)
  check(b.maxBnbWei > 0n && b.maxPriceWei > 0n, 'empty bid')
  return keccak(abi(CHAIN, d.launchId, address(b.bidder), b.maxBnbWei, b.maxPriceWei, b.salt, d.epoch))
}
const ELIGIBLE = label('BlindCurve.Eligibility.v1')
const SETTLED = label('BlindCurve.Settlement.v1')
export function eligibility(d: Domain, m: Member) {
  check(m.capWei > 0n, 'empty cap')
  return keccak(Buffer.concat([abi(ELIGIBLE), domain(d), abi(address(m.bidder), m.capWei)]))
}
export function settlementLeaf(d: Domain, commitment: Hex, bidder: Hex, amountWei: bigint,
  tokenAtoms: bigint, saltHash: Hex) {
  bytes(commitment, 32)
  bytes(saltHash, 32)
  return keccak(Buffer.concat([abi(SETTLED), domain(d), abi(commitment, address(bidder)),
    uint(amountWei), uint(tokenAtoms), bytes(saltHash, 32)]))
}
function parent(a: Hex, b: Hex) {
  const x = bytes(a, 32), y = bytes(b, 32)
  return keccak(Buffer.concat(Buffer.compare(x,y) < 0 ? [x,y] : [y,x]))
}
export function tree(leaves: readonly Hex[]) {
  const base = leaves.map(v => hex(bytes(v, 32))).sort()
  check(base.length && new Set(base).size === base.length, 'empty or duplicate leaves')
  const layers = [base]
  let level = base
  while (level.length > 1) {
    const next: Hex[] = []
    for (let i = 0; i < level.length; i += 2)
      next.push(i+1 === level.length ? level[i] : parent(level[i], level[i+1]))
    layers.push(next)
    level = next
  }
  return {
    root: level[0],
    proof(leaf: Hex) {
      let index = base.indexOf(hex(bytes(leaf,32)))
      check(index >= 0, 'unknown leaf')
      const proof: Hex[] = []
      for (const row of layers.slice(0,-1)) {
        if ((index ^ 1) < row.length) proof.push(row[index ^ 1])
        index = Math.floor(index / 2)
      }
      return proof
    }
  }
}
export function verify(root: Hex, leaf: Hex, proof: readonly Hex[]) {
  try {
    return proof.length <= 256 && proof.reduce(parent, hex(bytes(leaf, 32))) === hex(bytes(root, 32))
  } catch { return false }
}
export function allowlist(d: Domain, members: readonly Member[]) {
  check(new Set(members.map(v => address(v.bidder))).size === members.length, 'duplicate member')
  return tree(members.map(m => eligibility(d,m)))
}
