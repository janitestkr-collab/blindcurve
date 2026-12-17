import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createEVM } from '@ethereumjs/evm'
import { createCustomCommon, Mainnet, Hardfork } from '@ethereumjs/common'
import { bytesToHex, hexToBytes } from '@ethereumjs/util'
import { decodeFunctionResult, encodeFunctionData, keccak256 } from 'viem'
import { sha256 } from '../dist/index.js'
import { bidIdV3, policyHashV3, verifyBidV3 } from './bidV3.ts'

const ADMISSION_ARTIFACT_URL = new URL('../exports/admission_v3.json', import.meta.url)
const GAS_LIMIT = 30_000_000n

const FORBIDDEN_PRIVATE_KEYS = new Set([
  'salt',
  'blind',
  'maxPriceWei',
  'amountWei',
  'opening',
  'openings',
  'privateOpening',
  'openingCalldata',
  'fills',
  'settlementRows',
])

export function assertPublicBidFileClean(doc, path = 'root') {
  if (doc === null || typeof doc !== 'object') return
  if (Array.isArray(doc)) {
    doc.forEach((v, i) => assertPublicBidFileClean(v, `${path}[${i}]`))
    return
  }
  for (const [k, v] of Object.entries(doc)) {
    assert.ok(!FORBIDDEN_PRIVATE_KEYS.has(k), `Private field "${k}" forbidden in public export (${path})`)
    assertPublicBidFileClean(v, `${path}.${k}`)
  }
}

export function deserializePublicBidPayload(doc) {
  assert.equal(doc.version, 'BlindCurve/PublicBidV3/1', 'unexpected public bid version')
  assertPublicBidFileClean(doc)
  const p = doc.policy
  const policy = {
    launchId: p.launchId,
    epoch: BigInt(p.epoch),
    root: p.root,
    launchCapWei: BigInt(p.launchCapWei),
    lotWei: BigInt(p.lotWei),
    bondWei: BigInt(p.bondWei),
    x: BigInt(p.x),
    y: BigInt(p.y),
    raised: BigInt(p.raised),
    threshold: BigInt(p.threshold),
    modulesHash: p.modulesHash,
  }
  const s = doc.statement
  const statement = {
    policyHash: s.policyHash,
    bidder: s.bidder,
    capWei: BigInt(s.capWei),
    amount: { x: BigInt(s.amount.x), y: BigInt(s.amount.y) },
    limitCommitment: s.limitCommitment,
  }
  const path = doc.path
  const proof = doc.proof.map((part) => ({
    bit: { x: BigInt(part.bit.x), y: BigInt(part.bit.y) },
    e0: BigInt(part.e0),
    z0: BigInt(part.z0),
    e1: BigInt(part.e1),
    z1: BigInt(part.z1),
  }))
  return {
    expectedPolicyHash: doc.policyHash,
    expectedBidId: doc.bidId,
    calldata: doc.calldata,
    policy,
    statement,
    path,
    proof,
  }
}

export async function replayPublicBidV3(doc) {
  const artifact = JSON.parse(readFileSync(ADMISSION_ARTIFACT_URL, 'utf8'))
  const runtimeBytes = hexToBytes(artifact.runtimeBytecode)
  assert.equal(
    sha256(Buffer.from(runtimeBytes)),
    artifact.runtimeSha256,
    'admission_v3.json runtime SHA-256 mismatch'
  )

  const parsed = deserializePublicBidPayload(doc)
  const computedP = policyHashV3(parsed.policy)
  const computedI = bidIdV3(parsed.statement)
  const reencodedCalldata = encodeFunctionData({
    abi: artifact.abi,
    functionName: 'verifyBid',
    args: [parsed.expectedPolicyHash, parsed.policy, parsed.statement, parsed.path, parsed.proof],
  })

  const selectorMatches =
    typeof parsed.calldata === 'string' &&
    parsed.calldata.slice(0, 10).toLowerCase() === artifact.verifyBidSelector.toLowerCase()
  const calldataMatchesReencode =
    typeof parsed.calldata === 'string' &&
    parsed.calldata.toLowerCase() === reencodedCalldata.toLowerCase()
  const policyMatches =
    computedP.toLowerCase() === String(parsed.expectedPolicyHash).toLowerCase()
  const bidIdMatches = computedI.toLowerCase() === String(parsed.expectedBidId).toLowerCase()

  const tsStart = performance.now()
  const tsValid = verifyBidV3(
    parsed.expectedPolicyHash,
    parsed.policy,
    parsed.statement,
    parsed.path,
    parsed.proof
  )
  const tsMs = Math.round((performance.now() - tsStart) * 100) / 100

  const common = createCustomCommon({ chainId: 56 }, Mainnet, { hardfork: Hardfork.Cancun })
  const evm = await createEVM({ common })
  evm.journal.cleanJournal()
  for (const n of [6, 7]) evm.journal.addAlwaysWarmAddress(n.toString().padStart(40, '0'))

  const evmStart = performance.now()
  const rawInput = typeof parsed.calldata === 'string' ? parsed.calldata : reencodedCalldata
  const evmRun = await evm.runCode({
    code: runtimeBytes,
    data: hexToBytes(rawInput),
    gasLimit: GAS_LIMIT,
    isStatic: true,
  })
  const evmMs = Math.round((performance.now() - evmStart) * 100) / 100

  let evmValid = false
  let evmError = evmRun.exceptionError?.error ?? null
  const returnHex = bytesToHex(evmRun.returnValue)
  if (!evmError && evmRun.returnValue.length === 32) {
    try {
      const decoded = decodeFunctionResult({
        abi: artifact.abi,
        functionName: 'verifyBid',
        data: returnHex,
      })
      evmValid = decoded === true
    } catch (err) {
      evmError = err instanceof Error ? err.message : 'decode error'
    }
  }

  const ok =
    selectorMatches &&
    calldataMatchesReencode &&
    policyMatches &&
    bidIdMatches &&
    tsValid &&
    evmValid &&
    evmError === null

  return {
    ok,
    selectorMatches,
    calldataMatchesReencode,
    policyMatches,
    bidIdMatches,
    tsValid,
    evmValid,
    evmError,
    evmGas: Number(evmRun.executionGasUsed),
    tsMs,
    evmMs,
    calldataBytes: (rawInput.length - 2) / 2,
    calldataKeccak: keccak256(rawInput),
    runtimeSha256: artifact.runtimeSha256,
    policyHash: computedP,
    bidId: computedI,
  }
}

if (import.meta.main) {
  const fileArg = process.argv[2]
  if (!fileArg) {
    console.error('Usage: node core/verification/replayV3.mjs <public-bid-v3.json>')
    process.exit(1)
  }
  const fullPath = resolve(fileArg)
  const doc = JSON.parse(readFileSync(fullPath, 'utf8'))
  const result = await replayPublicBidV3(doc)
  console.log(JSON.stringify(result, null, 2))
  if (!result.ok) {
    process.exit(1)
  }
}
