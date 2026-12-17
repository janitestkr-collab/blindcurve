// Web Worker for A2: Browser-pure BN254 v3 proof generation, public calldata replay,
// 1-bit tamper verification, and live EthereumJS Cancun EVM execution (warm ECADD/ECMUL).
import { createCustomCommon, Hardfork, Mainnet } from '@ethereumjs/common'
import { createEVM, type EVM } from '@ethereumjs/evm'
import { bytesToHex as ethBytesToHex, hexToBytes as ethHexToBytes } from '@ethereumjs/util'
import { decodeFunctionResult, encodeFunctionData, keccak256 } from 'viem'
import {
  bidIdV3,
  policyHashV3,
  proveBidV3,
  verifyBidV3,
  type Hex,
  type PartV3,
  type PolicyV3,
  type StatementV3,
} from '@blindcurve/bidV3'
import admissionV3Raw from '../data/admissionV3.json?raw'

interface AdmissionArtifact {
  version: string
  contract: string
  verifyBidSelector: Hex
  runtimeSha256: string
  runtimeBytes: number
  runtimeBytecode: Hex
  abi: readonly Record<string, unknown>[]
}

export interface SerializedPolicyV3 {
  launchId: Hex
  epoch: string
  root: Hex
  launchCapWei: string
  lotWei: string
  bondWei: string
  x: string
  y: string
  raised: string
  threshold: string
  modulesHash: Hex
}

export interface SerializedPublicBidDoc {
  version: 'BlindCurve/PublicBidV3/1'
  policyHash: Hex
  bidId: Hex
  policy: SerializedPolicyV3
  statement: {
    policyHash: Hex
    bidder: Hex
    capWei: string
    amount: { x: string; y: string }
    limitCommitment: Hex
  }
  path: Hex[]
  proof: Array<{
    bit: { x: string; y: string }
    e0: string
    z0: string
    e1: string
    z1: string
  }>
  calldata: Hex
}

export type WorkerRequest =
  | {
      type: 'proveAndVerify'
      requestId: number
      policy: SerializedPolicyV3
      member: { bidder: Hex; capWei: string; path: Hex[] }
      amountWei: string
      maxPriceWei: string
    }
  | {
      type: 'verifyTampered'
      requestId: number
      publicDoc: SerializedPublicBidDoc
    }

export interface VerificationOutcome {
  ok: boolean
  selectorMatches: boolean
  calldataMatchesReencode: boolean
  policyMatches: boolean
  bidIdMatches: boolean
  tsValid: boolean
  tsMs: number
  evmStatus: 'verified' | 'rejected' | 'unavailable' | 'error'
  evmValid: boolean | null
  evmGas: number | null
  evmMs: number | null
  evmError: string | null
  calldataBytes: number
  calldataKeccak: Hex
  runtimeSha256: string
}

export type WorkerResponse =
  | {
      type: 'proveAndVerifyResult'
      requestId: number
      ok: true
      proveMs: number
      partCount: number
      publicDoc: SerializedPublicBidDoc
      exportJson: string
      verification: VerificationOutcome
    }
  | {
      type: 'tamperResult'
      requestId: number
      ok: true
      flippedField: 'proof[0].z0'
      originalZ0: string
      tamperedZ0: string
      tamperedDoc: SerializedPublicBidDoc
      verification: VerificationOutcome
    }
  | {
      type: 'error'
      requestId: number
      error: string
      timedOut?: boolean
    }

const GAS_LIMIT = 30_000_000n
const artifact: AdmissionArtifact = JSON.parse(admissionV3Raw) as AdmissionArtifact
const runtimeBytes = ethHexToBytes(artifact.runtimeBytecode)

let evmPromise: Promise<{ evm: EVM | null; reason: string | null }> | null = null

function uint256Hex(v: bigint): string {
  return v.toString(16).padStart(64, '0')
}

async function probeAndInitEvm(): Promise<{ evm: EVM | null; reason: string | null }> {
  try {
    const common = createCustomCommon({ chainId: 56 }, Mainnet, { hardfork: Hardfork.Cancun })
    const evm = await createEVM({ common })

    // Precompile self-probe:
    // 1. Valid ECADD(G, G) == 2G at address(6)
    // 2. Valid ECMUL(G, 2) == 2G at address(7)
    // 3. Invalid off-curve ECADD((1,1), (1,2)) MUST fail (non-zero error)
    const g = uint256Hex(1n) + uint256Hex(2n)
    const addRes = await evm.runCall({
      to: { bytes: ethHexToBytes('0x0000000000000000000000000000000000000006') } as never,
      data: ethHexToBytes(`0x${g}${g}`),
      gasLimit: 500_000n,
      isStatic: true,
    })
    const mulRes = await evm.runCall({
      to: { bytes: ethHexToBytes('0x0000000000000000000000000000000000000007') } as never,
      data: ethHexToBytes(`0x${g}${uint256Hex(2n)}`),
      gasLimit: 500_000n,
      isStatic: true,
    })
    const badRes = await evm.runCall({
      to: { bytes: ethHexToBytes('0x0000000000000000000000000000000000000006') } as never,
      data: ethHexToBytes(`0x${uint256Hex(1n)}${uint256Hex(1n)}${g}`),
      gasLimit: 500_000n,
      isStatic: true,
    })

    const addHex = ethBytesToHex(addRes.execResult.returnValue)
    const mulHex = ethBytesToHex(mulRes.execResult.returnValue)
    const validPrecompiles =
      !addRes.execResult.exceptionError &&
      !mulRes.execResult.exceptionError &&
      addRes.execResult.returnValue.length === 64 &&
      addHex === mulHex &&
      Boolean(badRes.execResult.exceptionError)

    if (!validPrecompiles) {
      return { evm: null, reason: 'BN254 ECADD/ECMUL precompile probe failed' }
    }
    return { evm, reason: null }
  } catch (err) {
    return {
      evm: null,
      reason: err instanceof Error ? err.message : 'Browser EVM unavailable',
    }
  }
}

function getBrowserEvm() {
  if (!evmPromise) {
    evmPromise = probeAndInitEvm()
  }
  return evmPromise
}

function deserializePolicy(p: SerializedPolicyV3): PolicyV3 {
  return {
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
}

function deserializeStatement(s: SerializedPublicBidDoc['statement']): StatementV3 {
  return {
    policyHash: s.policyHash,
    bidder: s.bidder,
    capWei: BigInt(s.capWei),
    amount: { x: BigInt(s.amount.x), y: BigInt(s.amount.y) },
    limitCommitment: s.limitCommitment,
  }
}

function deserializeProof(proof: SerializedPublicBidDoc['proof']): PartV3[] {
  return proof.map((part) => ({
    bit: { x: BigInt(part.bit.x), y: BigInt(part.bit.y) },
    e0: BigInt(part.e0),
    z0: BigInt(part.z0),
    e1: BigInt(part.e1),
    z1: BigInt(part.z1),
  }))
}

async function verifyPublicDoc(doc: SerializedPublicBidDoc): Promise<VerificationOutcome> {
  const policy = deserializePolicy(doc.policy)
  const statement = deserializeStatement(doc.statement)
  const proof = deserializeProof(doc.proof)

  const computedP = policyHashV3(policy)
  const computedI = bidIdV3(statement)
  const reencoded = encodeFunctionData({
    abi: artifact.abi,
    functionName: 'verifyBid',
    args: [doc.policyHash, policy, statement, doc.path, proof],
  })

  const selectorMatches =
    doc.calldata.slice(0, 10).toLowerCase() === artifact.verifyBidSelector.toLowerCase()
  const calldataMatchesReencode = doc.calldata.toLowerCase() === reencoded.toLowerCase()
  const policyMatches = computedP.toLowerCase() === doc.policyHash.toLowerCase()
  const bidIdMatches = computedI.toLowerCase() === doc.bidId.toLowerCase()

  const tsStart = performance.now()
  const tsValid = verifyBidV3(doc.policyHash, policy, statement, doc.path, proof)
  const tsMs = Math.round((performance.now() - tsStart) * 100) / 100

  const calldataBytes = (doc.calldata.length - 2) / 2
  const calldataKeccak = keccak256(doc.calldata)

  const { evm, reason } = await getBrowserEvm()
  if (!evm) {
    return {
      ok: selectorMatches && calldataMatchesReencode && policyMatches && bidIdMatches && tsValid,
      selectorMatches,
      calldataMatchesReencode,
      policyMatches,
      bidIdMatches,
      tsValid,
      tsMs,
      evmStatus: 'unavailable',
      evmValid: null,
      evmGas: null,
      evmMs: null,
      evmError: reason,
      calldataBytes,
      calldataKeccak,
      runtimeSha256: artifact.runtimeSha256,
    }
  }

  evm.journal.cleanJournal()
  for (const n of [6, 7]) {
    evm.journal.addAlwaysWarmAddress(n.toString().padStart(40, '0'))
  }
  const evmStart = performance.now()
  const run = await evm.runCode({
    code: runtimeBytes,
    data: ethHexToBytes(doc.calldata),
    gasLimit: GAS_LIMIT,
    isStatic: true,
  })
  const evmMs = Math.round((performance.now() - evmStart) * 100) / 100
  const evmGas = Number(run.executionGasUsed)
  const evmError = run.exceptionError?.error ?? null

  if (evmError || run.returnValue.length !== 32) {
    return {
      ok: false,
      selectorMatches,
      calldataMatchesReencode,
      policyMatches,
      bidIdMatches,
      tsValid,
      tsMs,
      evmStatus: 'error',
      evmValid: null,
      evmGas,
      evmMs,
      evmError: evmError ?? 'unexpected return length',
      calldataBytes,
      calldataKeccak,
      runtimeSha256: artifact.runtimeSha256,
    }
  }

  let evmValid = false
  try {
    const decoded = decodeFunctionResult({
      abi: artifact.abi,
      functionName: 'verifyBid',
      data: ethBytesToHex(run.returnValue),
    })
    if (typeof decoded !== 'boolean') {
      return {
        ok: false,
        selectorMatches,
        calldataMatchesReencode,
        policyMatches,
        bidIdMatches,
        tsValid,
        tsMs,
        evmStatus: 'error',
        evmValid: null,
        evmGas,
        evmMs,
        evmError: 'non-boolean verifyBid return value',
        calldataBytes,
        calldataKeccak,
        runtimeSha256: artifact.runtimeSha256,
      }
    }
    evmValid = decoded
  } catch (err) {
    return {
      ok: false,
      selectorMatches,
      calldataMatchesReencode,
      policyMatches,
      bidIdMatches,
      tsValid,
      tsMs,
      evmStatus: 'error',
      evmValid: null,
      evmGas,
      evmMs,
      evmError: err instanceof Error ? err.message : 'ABI decode error',
      calldataBytes,
      calldataKeccak,
      runtimeSha256: artifact.runtimeSha256,
    }
  }

  const ok =
    selectorMatches &&
    calldataMatchesReencode &&
    policyMatches &&
    bidIdMatches &&
    tsValid &&
    evmValid

  return {
    ok,
    selectorMatches,
    calldataMatchesReencode,
    policyMatches,
    bidIdMatches,
    tsValid,
    tsMs,
    evmStatus: evmValid ? 'verified' : 'rejected',
    evmValid,
    evmGas,
    evmMs,
    evmError: null,
    calldataBytes,
    calldataKeccak,
    runtimeSha256: artifact.runtimeSha256,
  }
}

export async function handleWorkerRequest(req: WorkerRequest): Promise<WorkerResponse> {
  try {
    if (req.type === 'proveAndVerify') {
      if (
        typeof globalThis.crypto === 'undefined' ||
        typeof globalThis.crypto.getRandomValues !== 'function'
      ) {
        return {
          type: 'error',
          requestId: req.requestId,
          error: 'Browser CSPRNG (crypto.getRandomValues) is unavailable; proof generation aborted.',
        }
      }

      const policy = deserializePolicy(req.policy)
      const member = {
        bidder: req.member.bidder,
        capWei: BigInt(req.member.capWei),
        path: req.member.path,
      }
      const amountWei = BigInt(req.amountWei)
      const maxPriceWei = BigInt(req.maxPriceWei)

      const proveStart = performance.now()
      const proved = proveBidV3(policy, member, {
        bidder: member.bidder,
        amountWei,
        maxPriceWei,
      })
      const proveMs = Math.round((performance.now() - proveStart) * 100) / 100

      // Build strictly public calldata & document. Private opening (salt, blind, amountWei, maxPriceWei) is never serialized.
      const calldata = encodeFunctionData({
        abi: artifact.abi,
        functionName: 'verifyBid',
        args: [
          proved.publicBid.policyHash,
          policy,
          proved.publicBid.statement,
          proved.publicBid.path,
          proved.publicBid.proof,
        ],
      })

      const publicDoc: SerializedPublicBidDoc = {
        version: 'BlindCurve/PublicBidV3/1',
        policyHash: proved.publicBid.policyHash,
        bidId: proved.bidId,
        policy: req.policy,
        statement: {
          policyHash: proved.publicBid.statement.policyHash,
          bidder: proved.publicBid.statement.bidder,
          capWei: proved.publicBid.statement.capWei.toString(),
          amount: {
            x: proved.publicBid.statement.amount.x.toString(),
            y: proved.publicBid.statement.amount.y.toString(),
          },
          limitCommitment: proved.publicBid.statement.limitCommitment,
        },
        path: [...proved.publicBid.path],
        proof: proved.publicBid.proof.map((part) => ({
          bit: { x: part.bit.x.toString(), y: part.bit.y.toString() },
          e0: part.e0.toString(),
          z0: part.z0.toString(),
          e1: part.e1.toString(),
          z1: part.z1.toString(),
        })),
        calldata,
      }

      // Replay ONLY public bytes through verifier.
      const verification = await verifyPublicDoc(publicDoc)
      const exportJson = JSON.stringify(publicDoc, null, 2) + '\n'

      return {
        type: 'proveAndVerifyResult',
        requestId: req.requestId,
        ok: true,
        proveMs,
        partCount: publicDoc.proof.length,
        publicDoc,
        exportJson,
        verification,
      }
    }

    if (req.type === 'verifyTampered') {
      const originalZ0 = req.publicDoc.proof[0].z0
      const tamperedZ0 = (BigInt(originalZ0) ^ 1n).toString()
      const tamperedProof = req.publicDoc.proof.map((part, idx) =>
        idx === 0 ? { ...part, z0: tamperedZ0 } : part
      )
      const policy = deserializePolicy(req.publicDoc.policy)
      const statement = deserializeStatement(req.publicDoc.statement)
      const proofBigInt = deserializeProof(tamperedProof)
      const tamperedCalldata = encodeFunctionData({
        abi: artifact.abi,
        functionName: 'verifyBid',
        args: [req.publicDoc.policyHash, policy, statement, req.publicDoc.path, proofBigInt],
      })

      const tamperedDoc: SerializedPublicBidDoc = {
        ...req.publicDoc,
        proof: tamperedProof,
        calldata: tamperedCalldata,
      }

      const verification = await verifyPublicDoc(tamperedDoc)
      return {
        type: 'tamperResult',
        requestId: req.requestId,
        ok: true,
        flippedField: 'proof[0].z0',
        originalZ0,
        tamperedZ0,
        tamperedDoc,
        verification,
      }
    }

    return {
      type: 'error',
      requestId: 0,
      error: 'Unknown worker request type',
    }
  } catch (err) {
    return {
      type: 'error',
      requestId: req.requestId,
      error: err instanceof Error ? err.message : 'Worker execution failed',
    }
  }
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.addEventListener('message', (ev: MessageEvent<WorkerRequest>) => {
    void handleWorkerRequest(ev.data).then((resp) => {
      self.postMessage(resp)
    })
  })
}
