import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { encodeFunctionData, keccak256 } from 'viem'
import { sha256 } from '../dist/index.js'
import {
  compileV3Contracts,
  PINNED_V1_CLEARING_SHA256,
  PINNED_V2_EVM_ZK_SHA256,
} from './buildV3.mjs'
import { deterministicDraw, runV3CappedScenario } from './clearV3.mjs'
import { compileAndRun } from './evm.mjs'
import { proveTotalV3, verifyTotalV3 } from './totalV3.ts'

const DEFAULT_RECEIPT_PATH = new URL('../exports/receipt_v3.json', import.meta.url)

function serializePoint(pt) {
  return { x: pt.x.toString(), y: pt.y.toString() }
}

function deserializePoint(pt) {
  return { x: BigInt(pt.x), y: BigInt(pt.y) }
}

function serializePolicy(p) {
  return {
    launchId: p.launchId,
    epoch: p.epoch.toString(),
    root: p.root,
    launchCapWei: p.launchCapWei.toString(),
    lotWei: p.lotWei.toString(),
    bondWei: p.bondWei.toString(),
    x: p.x.toString(),
    y: p.y.toString(),
    raised: p.raised.toString(),
    threshold: p.threshold.toString(),
    modulesHash: p.modulesHash,
  }
}

function deserializePolicy(p) {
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

function serializeStatement(s) {
  return {
    policyHash: s.policyHash,
    bidder: s.bidder,
    capWei: s.capWei.toString(),
    amount: serializePoint(s.amount),
    limitCommitment: s.limitCommitment,
  }
}

function deserializeStatement(s) {
  return {
    policyHash: s.policyHash,
    bidder: s.bidder,
    capWei: BigInt(s.capWei),
    amount: deserializePoint(s.amount),
    limitCommitment: s.limitCommitment,
  }
}

function serializePart(part) {
  return {
    bit: serializePoint(part.bit),
    e0: part.e0.toString(),
    z0: part.z0.toString(),
    e1: part.e1.toString(),
    z1: part.z1.toString(),
  }
}

function deserializePart(part) {
  return {
    bit: deserializePoint(part.bit),
    e0: BigInt(part.e0),
    z0: BigInt(part.z0),
    e1: BigInt(part.e1),
    z1: BigInt(part.z1),
  }
}

function serializeBatch(b) {
  return {
    launchId: b.launchId,
    epoch: b.epoch.toString(),
    eligibilityRoot: b.eligibilityRoot,
    settlementRoot: b.settlementRoot,
    collectedWei: b.collectedWei.toString(),
    tokensOut: b.tokensOut.toString(),
    migrate: b.migrate,
  }
}

function deserializeBatch(b) {
  return {
    launchId: b.launchId,
    epoch: BigInt(b.epoch),
    eligibilityRoot: b.eligibilityRoot,
    settlementRoot: b.settlementRoot,
    collectedWei: BigInt(b.collectedWei),
    tokensOut: BigInt(b.tokensOut),
    migrate: b.migrate,
  }
}

export async function generateReceiptV3({ write = true } = {}) {
  const admissionRaw = readFileSync(new URL('../exports/admission_v3.json', import.meta.url), 'utf8')
  const admissionSha256 = sha256(admissionRaw)
  const v1Raw = readFileSync(new URL('../exports/clearing_proof.json', import.meta.url), 'utf8')
  assert.equal(sha256(v1Raw), PINNED_V1_CLEARING_SHA256, 'v1 clearing_proof.json SHA mismatch')
  const v1Data = JSON.parse(v1Raw)

  const [{ contracts: v3Contracts, artifacts: v3Artifacts, compiler }, { contracts: v1Contracts }] =
    await Promise.all([
      compileV3Contracts(['BlindCurveAdmissionV3.sol', 'BlindCurveTotalV3.sol']),
      compileAndRun(),
    ])
  const admissionContract = v3Contracts.BlindCurveAdmissionV3
  const totalContract = v3Contracts.BlindCurveTotalV3
  const hookContract = v1Contracts.BlindCurveHook
  const settlementContract = v1Contracts.BlindCurveSettlementVerifier

  const scenarios = {}

  for (const mode of ['4STOCK', 'MEME']) {
    const v1Scenario = v1Data.scenarios.find((s) => s.mode === mode)
    assert.ok(v1Scenario, `v1 scenario missing: ${mode}`)

    const { scenario, frozen, cleared } = await runV3CappedScenario(mode, {
      evmAdmission: admissionContract,
      evmSettlement: settlementContract,
      seedPrefix: 'BlindCurve.ReceiptV3.Export',
    })

    // Exact paid/atoms parity vs v1; 4STOCK escrow & returned each smaller by 0.278 BNB.
    assert.equal(cleared.collectedWei, BigInt(v1Scenario.receipt.collectedWei))
    assert.equal(cleared.tokensOut, BigInt(v1Scenario.receipt.tokensOut))
    assert.equal(cleared.escrow, BigInt(v1Scenario.blindBatch.escrowWei) - scenario.overCapExcessWei)
    assert.equal(
      cleared.returned,
      BigInt(v1Scenario.blindBatch.returnedWei) - scenario.overCapExcessWei
    )
    assert.equal(cleared.forfeitedWei, 0n)
    assert.equal(cleared.principalRefunds, 0n)
    assert.equal(cleared.totalProofEligible, true)

    const batch = {
      launchId: scenario.policy.launchId,
      epoch: scenario.policy.epoch,
      eligibilityRoot: scenario.policy.root,
      settlementRoot: cleared.settlementRoot,
      collectedWei: cleared.collectedWei,
      tokensOut: cleared.tokensOut,
      migrate: cleared.migrated,
    }

    // Verify routeDigest parity with existing BlindCurveHook.preview ABI (unchanged).
    const hookPreview = await hookContract.call('preview', scenario.routes, batch)
    assert.equal(hookPreview.raw, cleared.routePreview.routeDigest, 'hook preview routeDigest mismatch')

    const totalProved = proveTotalV3({
      policy: scenario.policy,
      routes: scenario.routes,
      batch,
      tickets: cleared.admittedPublic,
      sumBlindModQ: cleared.totalProofSumBlind,
      fullFillPreconditionsMet: cleared.totalProofEligible,
      drawBytes32: deterministicDraw(`BlindCurve.TotalProof.v3.${mode}`),
    })
    assert.equal(totalProved.applicable, true)
    assert.equal(totalProved.routeDigest, cleared.routePreview.routeDigest)

    // Verify in TS and in BlindCurveTotalV3.sol EVM.
    const tsVerify = verifyTotalV3(
      {
        policyHash: totalProved.policyHash,
        ticketRoot: totalProved.ticketRoot,
        ticketCount: totalProved.ticketCount,
      },
      scenario.policy,
      scenario.routes,
      batch,
      cleared.admittedPublic,
      totalProved.proof,
      { verifyAdmissions: true }
    )
    assert.equal(tsVerify.ok, true, tsVerify.reason)
    assert.equal(tsVerify.verifiedAdmissions, 51)

    const statements = cleared.admittedPublic.map((t) => t.statement)
    const pinnedStruct = {
      policyHash: totalProved.policyHash,
      ticketRoot: totalProved.ticketRoot,
      ticketCount: BigInt(totalProved.ticketCount),
    }
    const evmTotal = await totalContract.call(
      'verifyTotal',
      pinnedStruct,
      scenario.policy,
      scenario.routes,
      batch,
      statements,
      totalProved.proof
    )
    assert.equal(evmTotal.value[0], true, `${mode} EVM verifyTotal returned false`)
    assert.equal(evmTotal.value[1], totalProved.routeDigest, `${mode} EVM routeDigest mismatch`)

    const admissionGases = cleared.admittedPublic.map((t) => t.evmVerifyGas)
    const totalAdmissionGas = admissionGases.reduce((a, b) => a + b, 0)
    const avgAdmissionGas = Math.round(totalAdmissionGas / admissionGases.length)
    const previewCalldata = cleared.routePreview.data
    const verifyTotalCalldata = encodeFunctionData({
      abi: totalContract.abi,
      functionName: 'verifyTotal',
      args: [
        pinnedStruct,
        scenario.policy,
        scenario.routes,
        batch,
        statements,
        totalProved.proof,
      ],
    })

    scenarios[mode] = {
      mode,
      scenarioType: 'v3-capped',
      fullFill: true,
      overCapIndicesInV1: scenario.overCapIndices,
      overCapExcessRemovedWei: scenario.overCapExcessWei.toString(),
      pinned: {
        policyHash: totalProved.policyHash,
        ticketRoot: frozen.ticketRoot,
        ticketCount: frozen.ticketCount,
      },
      policy: serializePolicy(scenario.policy),
      routes: scenario.routes,
      batch: serializeBatch(batch),
      routeDigest: totalProved.routeDigest,
      previewCalldata,
      previewCalldataBytes: (previewCalldata.length - 2) / 2,
      totalProof: {
        A: serializePoint(totalProved.proof.A),
        z: totalProved.proof.z.toString(),
      },
      evmMetrics: {
        admittedCount: cleared.admittedPublic.length,
        avgAdmissionGas,
        minAdmissionGas: Math.min(...admissionGases),
        maxAdmissionGas: Math.max(...admissionGases),
        settlementGas: cleared.settlementEvmGas,
        verifyTotalGas: evmTotal.gas,
        verifyTotalCalldataBytes: (verifyTotalCalldata.length - 2) / 2,
        verifyTotalCalldataKeccak: keccak256(verifyTotalCalldata),
      },
      accounting: {
        collectedWei: cleared.collectedWei.toString(),
        tokensOut: cleared.tokensOut.toString(),
        escrowWei: cleared.escrow.toString(),
        returnedWei: cleared.returned.toString(),
        forfeitedWei: cleared.forfeitedWei.toString(),
        principalRefundsWei: cleared.principalRefunds.toString(),
        auditedWallets: cleared.auditedWallets,
      },
      tickets: cleared.admittedPublic.map((t) => ({
        statement: serializeStatement(t.statement),
        path: t.path,
        proof: t.proof.map(serializePart),
      })),
    }
  }

  const payload = {
    version: 'BlindCurve/ReceiptV3/1',
    synthetic: true,
    chainId: '56',
    adapterStatus: 'Proposed local adapter — official OpenFour Hub ABI/deployment unverified',
    parentSha256: {
      clearingProof: PINNED_V1_CLEARING_SHA256,
      evmZkProof: PINNED_V2_EVM_ZK_SHA256,
      admissionV3: admissionSha256,
    },
    compiler,
    contracts: {
      BlindCurveAdmissionV3: {
        initSha256: v3Artifacts.BlindCurveAdmissionV3.initSha256,
        runtimeSha256: v3Artifacts.BlindCurveAdmissionV3.runtimeSha256,
        runtimeBytes: v3Artifacts.BlindCurveAdmissionV3.runtimeBytes,
      },
      BlindCurveTotalV3: {
        initSha256: v3Artifacts.BlindCurveTotalV3.initSha256,
        runtimeSha256: v3Artifacts.BlindCurveTotalV3.runtimeSha256,
        runtimeBytes: v3Artifacts.BlindCurveTotalV3.runtimeBytes,
      },
    },
    scope:
      'Proves sum(C_i) - B*G = s*H for 100% full-fill v3-capped synthetic batches (3 <= n <= 64, 0 refunds, 0 forfeits). Does not prove individual price satisfaction, transfers, or off-roster omission. Public synthetic fixtures carry no operational secrecy.',
    scenarios,
  }

  const serialized = JSON.stringify(payload, null, 2) + '\n'
  if (write) {
    writeFileSync(DEFAULT_RECEIPT_PATH, serialized, 'utf8')
  }
  return { payload, serialized, sha256: sha256(serialized) }
}

const FORBIDDEN_PRIVATE_KEYS = new Set([
  'salt',
  'blind',
  'maxPriceWei',
  'amountWei',
  'opening',
  'openings',
  'privateOpening',
  'fills',
])

function assertNoPrivateLeak(value, path = 'root') {
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoPrivateLeak(item, `${path}[${idx}]`))
    return
  }
  for (const [k, v] of Object.entries(value)) {
    assert.ok(!FORBIDDEN_PRIVATE_KEYS.has(k), `Forbidden private field "${k}" at ${path}`)
    assertNoPrivateLeak(v, `${path}.${k}`)
  }
}

export async function verifyReceiptFile(filePath = DEFAULT_RECEIPT_PATH, { pinnedContexts = null } = {}) {
  const raw = readFileSync(filePath, 'utf8')
  const fileSha256 = sha256(raw)
  const doc = JSON.parse(raw)
  assert.equal(doc.version, 'BlindCurve/ReceiptV3/1', 'unexpected receipt version')
  assertNoPrivateLeak(doc)

  const [{ contracts: v3Contracts }, { contracts: v1Contracts }] = await Promise.all([
    compileV3Contracts(['BlindCurveAdmissionV3.sol', 'BlindCurveTotalV3.sol']),
    compileAndRun(),
  ])
  const admissionContract = v3Contracts.BlindCurveAdmissionV3
  const totalContract = v3Contracts.BlindCurveTotalV3
  const hookContract = v1Contracts.BlindCurveHook

  const summary = { fileSha256, scenarios: {} }
  const modeEntries = Object.entries(doc.scenarios ?? {})
  assert.ok(modeEntries.length > 0, 'receipt contains no scenarios')

  for (const [mode, sc] of modeEntries) {
    const policy = deserializePolicy(sc.policy)
    const batch = deserializeBatch(sc.batch)
    const tickets = sc.tickets.map((t) => ({
      statement: deserializeStatement(t.statement),
      path: t.path,
      proof: t.proof.map(deserializePart),
    }))
    const totalProof = {
      A: deserializePoint(sc.totalProof.A),
      z: BigInt(sc.totalProof.z),
    }
    const pinned = pinnedContexts?.[mode] ?? sc.pinned

    // 1. Independent TS verification of ALL admission proofs + R + sum(C) + quote + routeDigest + Schnorr total
    const tsRes = verifyTotalV3(pinned, policy, sc.routes, batch, tickets, totalProof, {
      verifyAdmissions: true,
    })
    assert.equal(tsRes.ok, true, `[${mode}] TS verifyTotalV3 failed: ${tsRes.reason}`)
    assert.equal(tsRes.routeDigest, sc.routeDigest, `[${mode}] routeDigest mismatch`)

    // 2. Independent EVM verification of EVERY admission proof
    let evmAdmissionsPassed = 0
    for (let i = 0; i < tickets.length; i++) {
      const t = tickets[i]
      const res = await admissionContract.call(
        'verifyBid',
        pinned.policyHash,
        policy,
        t.statement,
        t.path,
        t.proof
      )
      assert.equal(res.value, true, `[${mode}] EVM admission failed at index ${i}`)
      evmAdmissionsPassed++
    }

    // 3. Independent EVM verification of BlindCurveTotalV3.verifyTotal
    const evmTotal = await totalContract.call(
      'verifyTotal',
      {
        policyHash: pinned.policyHash,
        ticketRoot: pinned.ticketRoot,
        ticketCount: BigInt(pinned.ticketCount),
      },
      policy,
      sc.routes,
      batch,
      tickets.map((t) => t.statement),
      totalProof
    )
    assert.equal(evmTotal.value[0], true, `[${mode}] EVM verifyTotal failed`)
    assert.equal(evmTotal.value[1], sc.routeDigest, `[${mode}] EVM verifyTotal routeDigest mismatch`)

    // 4. Verify exact parity with existing BlindCurveHook.preview
    const hookPreview = await hookContract.call('preview', sc.routes, batch)
    assert.equal(hookPreview.raw, sc.routeDigest, `[${mode}] BlindCurveHook.preview mismatch`)

    summary.scenarios[mode] = {
      ticketCount: pinned.ticketCount,
      tsAdmissionsPassed: tsRes.verifiedAdmissions,
      evmAdmissionsPassed,
      verifyTotalGas: evmTotal.gas,
      routeDigest: evmTotal.value[1],
    }
  }

  return summary
}

if (import.meta.main) {
  const cmd = process.argv[2] ?? 'verify'
  if (cmd === 'export') {
    const res = await generateReceiptV3({ write: true })
    console.log('wrote core/exports/receipt_v3.json SHA-256', res.sha256)
    for (const [mode, sc] of Object.entries(res.payload.scenarios)) {
      console.log(
        `${mode} | n=${sc.pinned.ticketCount} avgAdmissionGas=${sc.evmMetrics.avgAdmissionGas} verifyTotalGas=${sc.evmMetrics.verifyTotalGas} routeDigest=${sc.routeDigest}`
      )
    }
  } else if (cmd === 'verify') {
    const target = process.argv[3] ? resolve(process.argv[3]) : DEFAULT_RECEIPT_PATH
    const summary = await verifyReceiptFile(target)
    console.log('PASS receiptV3 verify', JSON.stringify(summary, null, 2))
  } else {
    throw new Error(`Unknown command "${cmd}". Use: export | verify [file]`)
  }
}
