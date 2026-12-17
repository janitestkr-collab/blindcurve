import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { bn254 } from '@noble/curves/bn254.js'
import { encodeFunctionData } from 'viem'
import { fixture, label, sha256 } from '../dist/index.js'
import {
  bidIdV3,
  BN254_Q,
  buildMerkleTree,
  eligibilityLeafV3,
  modulesHashV3,
  opensBidV3,
  policyHashV3,
  proveBidV3,
  verifyBidV3,
  ZERO_BYTES32,
} from '../verification/bidV3.ts'
import {
  buildAdmissionV3Artifact,
  compileV3Contracts,
  PINNED_V1_CLEARING_SHA256,
  PINNED_V2_EVM_ZK_SHA256,
} from '../verification/buildV3.mjs'
import {
  buildV3CappedScenario,
  createV3Session,
  deterministicDraw,
  runV3CappedScenario,
  SYNTHETIC_ROUTES_V3,
} from '../verification/clearV3.mjs'
import { compileAndRun } from '../verification/evm.mjs'
import { replayPublicBidV3 } from '../verification/replayV3.mjs'
import { verifyReceiptDocument, verifyReceiptFile } from '../verification/receiptV3.mjs'
import { proveTotalV3, verifyTotalV3 } from '../verification/totalV3.ts'

const [{ contracts: v3Contracts, artifacts: v3Artifacts }, { contracts: v1Contracts }] =
  await Promise.all([
    compileV3Contracts(['BlindCurveAdmissionV3.sol', 'BlindCurveTotalV3.sol']),
    compileAndRun(),
  ])

const admissionEvm = v3Contracts.BlindCurveAdmissionV3
const totalEvm = v3Contracts.BlindCurveTotalV3
const settlementEvm = v1Contracts.BlindCurveSettlementVerifier

function makeCustomPolicy(launchTag, members, overrides = {}) {
  const launchId = label(`BlindCurve.V3Test.${launchTag}`)
  const epoch = overrides.epoch ?? 1n
  const leaves = members.map((m) => eligibilityLeafV3(launchId, epoch, m.bidder, m.capWei))
  const eligTree = buildMerkleTree(leaves)
  const routes = overrides.routes ?? SYNTHETIC_ROUTES_V3
  const policy = {
    launchId,
    epoch,
    root: eligTree.root,
    launchCapWei: overrides.launchCapWei ?? 200_000_000_000_000_000n,
    lotWei: overrides.lotWei ?? 1_000_000_000_000_000n,
    bondWei: overrides.bondWei ?? 10_000_000_000_000_000n,
    x: overrides.x ?? 24n * 10n ** 18n,
    y: overrides.y ?? 100_000_000n * 10n ** 18n,
    raised: overrides.raised ?? 0n,
    threshold: overrides.threshold ?? 10n * 10n ** 18n,
    modulesHash: modulesHashV3(routes),
  }
  const withPaths = members.map((m) => ({
    ...m,
    path: eligTree.proof(eligibilityLeafV3(launchId, epoch, m.bidder, m.capWei)),
  }))
  return { policy, policyHash: policyHashV3(policy), routes, members: withPaths }
}

const WALLETS = [
  '0x0000000000000000000000000000000000000001',
  '0x0000000000000000000000000000000000000002',
  '0x0000000000000000000000000000000000000003',
  '0x0000000000000000000000000000000000000004',
]

test('v3 | pinned v1 & v2 artifacts remain untouched byte-for-byte', () => {
  const v1Raw = readFileSync(new URL('../exports/clearing_proof.json', import.meta.url), 'utf8')
  const v2Raw = readFileSync(new URL('../exports/evm_zk_proof.json', import.meta.url), 'utf8')
  assert.equal(sha256(v1Raw), PINNED_V1_CLEARING_SHA256)
  assert.equal(sha256(v2Raw), PINNED_V2_EVM_ZK_SHA256)
})

test('v3 | admission_v3.json matches deterministic solc 0.8.30 Cancun build', async () => {
  const existing = readFileSync(new URL('../exports/admission_v3.json', import.meta.url), 'utf8')
  const built = await buildAdmissionV3Artifact({ write: false })
  assert.equal(sha256(existing), built.sha256)
  assert.equal(built.payload.runtimeSha256, v3Artifacts.BlindCurveAdmissionV3.runtimeSha256)
})

test('v3 A1 | 4STOCK & MEME v3-capped 51x2 full TS+EVM admission, open, settlement & exact v1 paid/atoms parity', async () => {
  const v1Raw = readFileSync(new URL('../exports/clearing_proof.json', import.meta.url), 'utf8')
  const v1Scenarios = JSON.parse(v1Raw).scenarios

  for (const mode of ['4STOCK', 'MEME']) {
    const v1Sc = v1Scenarios.find((s) => s.mode === mode)
    const { scenario, cleared } = await runV3CappedScenario(mode, {
      evmAdmission: admissionEvm,
      evmSettlement: settlementEvm,
      seedPrefix: 'v3.test.parity',
    })

    if (mode === '4STOCK') {
      assert.deepEqual(scenario.overCapIndices, [8, 12, 20, 24, 32, 36, 44])
      assert.equal(scenario.overCapExcessWei, 278_000_000_000_000_000n)
      assert.equal(cleared.collectedWei, 7_153_000_000_000_000_000n)
    } else {
      assert.deepEqual(scenario.overCapIndices, [])
      assert.equal(scenario.overCapExcessWei, 0n)
      assert.equal(cleared.collectedWei, 15_162_000_000_000_000_000n)
    }

    assert.equal(cleared.admittedCount, 51)
    assert.equal(cleared.revealedCount, 51)
    assert.equal(cleared.auditedWallets, 51)
    assert.equal(cleared.settlementEvmVerified, true)
    assert.equal(cleared.collectedWei, BigInt(v1Sc.receipt.collectedWei))
    assert.equal(cleared.tokensOut, BigInt(v1Sc.receipt.tokensOut))
    assert.equal(cleared.escrow, BigInt(v1Sc.blindBatch.escrowWei) - scenario.overCapExcessWei)
    assert.equal(cleared.returned, BigInt(v1Sc.blindBatch.returnedWei) - scenario.overCapExcessWei)
    assert.equal(cleared.forfeitedWei, 0n)
    assert.equal(cleared.principalRefunds, 0n)

    // Compare EVERY individual wallet's paid wei and tokenAtoms against v1 core clearing.
    const { launch: v1L, tickets: v1T, bids: v1B } = fixture(mode)
    const { clear } = await import('../dist/index.js')
    const v1Cleared = clear(v1L, v1T, v1B)
    assert.equal(cleared.fills.length, v1Cleared.fills.length)
    for (let i = 0; i < cleared.fills.length; i++) {
      assert.equal(cleared.fills[i].bidder, v1Cleared.fills[i].bidder)
      assert.equal(cleared.fills[i].amountWei, v1Cleared.fills[i].amountWei)
      assert.equal(cleared.fills[i].tokenAtoms, v1Cleared.fills[i].tokenAtoms)
    }

    // Ensure v3 roots and routeDigest are strictly distinct from v1 (never conflated).
    assert.notEqual(scenario.policy.launchId, v1Sc.receipt.launchId)
    assert.notEqual(scenario.policy.root, v1Sc.receipt.eligibilityRoot)
    assert.notEqual(cleared.settlementRoot, v1Sc.receipt.settlementRoot)
    assert.notEqual(cleared.routePreview.routeDigest, v1Sc.syntheticHook.routeDigest)
  }
})

test('v3 A1 | 3 permutations of frozen tickets produce identical settlement results (4STOCK & MEME)', async () => {
  const baseIdx = Array.from({ length: 51 }, (_, i) => i)
  const revIdx = [...baseIdx].reverse()
  // gcd(19, 51) = 1 -> true bijection across all 51 tickets
  const permIdx = baseIdx.map((_, i) => (i * 19 + 7) % 51)

  for (const mode of ['4STOCK', 'MEME']) {
    const r1 = await runV3CappedScenario(mode, {
      evmSettlement: settlementEvm,
      order: baseIdx,
      seedPrefix: 'perm',
    })
    const r2 = await runV3CappedScenario(mode, {
      evmSettlement: settlementEvm,
      order: revIdx,
      seedPrefix: 'perm',
    })
    const r3 = await runV3CappedScenario(mode, {
      evmSettlement: settlementEvm,
      order: permIdx,
      seedPrefix: 'perm',
    })

    for (const other of [r2, r3]) {
      assert.equal(other.frozen.ticketRoot, r1.frozen.ticketRoot, `${mode} ticketRoot drift`)
      assert.equal(other.cleared.settlementRoot, r1.cleared.settlementRoot, `${mode} settlementRoot drift`)
      assert.equal(other.cleared.collectedWei, r1.cleared.collectedWei, `${mode} collectedWei drift`)
      assert.equal(other.cleared.tokensOut, r1.cleared.tokensOut, `${mode} tokensOut drift`)
      assert.equal(
        other.cleared.routePreview.routeDigest,
        r1.cleared.routePreview.routeDigest,
        `${mode} routeDigest drift`
      )
      assert.deepEqual(other.cleared.fills, r1.cleared.fills, `${mode} fills drift`)
    }
  }
})

test('v3 A1 | negative admission & opening rejection matrix (TS + EVM parity)', async () => {
  const { policy, policyHash, members } = makeCustomPolicy('neg-matrix', [
    { bidder: WALLETS[0], capWei: 120_000_000_000_000_000n },
    { bidder: WALLETS[1], capWei: 200_000_000_000_000_000n },
    { bidder: WALLETS[2], capWei: 200_000_000_000_000_000n },
  ])
  const m0 = members[0]
  const amountWei = 100_000_000_000_000_000n
  const maxPriceWei = 10n ** 12n

  // Prover guards: over-cap +1 wei, off-lot
  assert.throws(
    () =>
      proveBidV3(
        policy,
        m0,
        { bidder: m0.bidder, amountWei: m0.capWei + 1n, maxPriceWei },
        { drawBytes32: deterministicDraw('overcap') }
      ),
    /over cap/
  )
  assert.throws(
    () =>
      proveBidV3(
        policy,
        m0,
        { bidder: m0.bidder, amountWei: amountWei - 1n, maxPriceWei },
        { drawBytes32: deterministicDraw('offlot') }
      ),
    /off lot/
  )

  const proved = proveBidV3(
    policy,
    m0,
    { bidder: m0.bidder, amountWei, maxPriceWei },
    { drawBytes32: deterministicDraw('valid-neg') }
  )
  const { statement, path, proof } = proved.publicBid

  async function expectVerify(labelName, pHash, pol, st, pth, prf, expected) {
    const ts = verifyBidV3(pHash, pol, st, pth, prf)
    const evm = (await admissionEvm.call('verifyBid', pHash, pol, st, pth, prf)).value
    assert.equal(ts, expected, `${labelName} (TS)`)
    assert.equal(evm, expected, `${labelName} (EVM)`)
  }

  await expectVerify('valid', policyHash, policy, statement, path, proof, true)

  // 1-bit flip in z0
  const flippedProof = [{ ...proof[0], z0: proof[0].z0 ^ 1n }, ...proof.slice(1)]
  await expectVerify('flippedBitZ0', policyHash, policy, statement, path, flippedProof, false)

  // Non-canonical challenge >= Q
  const nonCanonical = [{ ...proof[0], e0: proof[0].e0 + BN254_Q }, ...proof.slice(1)]
  await expectVerify('nonCanonicalE0', policyHash, policy, statement, path, nonCanonical, false)

  // Off-curve point & infinity point return false cleanly in BOTH TS and EVM
  const offCurve = [{ ...proof[0], bit: { x: 1n, y: 1n } }, ...proof.slice(1)]
  await expectVerify('offCurveBit', policyHash, policy, statement, path, offCurve, false)
  const infAmount = { ...statement, amount: { x: 0n, y: 0n } }
  await expectVerify('infinityAmount', policyHash, policy, infAmount, path, proof, false)

  // Over-cap C + (cap - amount + 1)*G rejected
  const Point = bn254.G1.Point
  const deltaOver = m0.capWei + 1n - amountWei
  const overC = Point.fromAffine(statement.amount).add(Point.BASE.multiply(deltaOver)).toAffine()
  await expectVerify(
    'overCapPoint',
    policyHash,
    policy,
    { ...statement, amount: overC },
    path,
    proof,
    false
  )

  // Wrong path, wrong policyHash, wrong lotWei
  await expectVerify('wrongPath', policyHash, policy, statement, members[1].path, proof, false)
  await expectVerify('wrongPolicyHash', ZERO_BYTES32, policy, statement, path, proof, false)
  await expectVerify(
    'wrongLot',
    policyHash,
    { ...policy, lotWei: policy.lotWei + 1n },
    statement,
    path,
    proof,
    false
  )

  // Session state machine & opening rejections
  const session = createV3Session(policy, { evmAdmission: admissionEvm, evmSettlement: settlementEvm })
  await session.admit(m0.bidder, proved.publicBid, amountWei)

  // Duplicate wallet (including uppercase)
  await assert.rejects(
    () => session.admit('0x' + m0.bidder.slice(2).toUpperCase(), proved.publicBid, amountWei),
    /duplicate/
  )

  // Open before freeze rejected
  await assert.rejects(() => session.open(m0.bidder, proved.opening), /frozen/)

  session.freeze()

  // Admit after freeze rejected
  const proved1 = proveBidV3(
    policy,
    members[1],
    { bidder: members[1].bidder, amountWei, maxPriceWei },
    { drawBytes32: deterministicDraw('m1-after') }
  )
  await assert.rejects(() => session.admit(members[1].bidder, proved1.publicBid, amountWei), /closed/)

  // Wrong price, wrong blind, wrong salt, wrong amount all rejected on open (TS + EVM)
  for (const [tag, badOpening] of [
    ['wrongPrice', { ...proved.opening, maxPriceWei: maxPriceWei + 1n }],
    ['wrongBlind', { ...proved.opening, blind: (proved.opening.blind + 1n) % BN254_Q }],
    ['wrongSalt', { ...proved.opening, salt: label('wrong-salt') }],
    ['wrongAmount', { ...proved.opening, amountWei: amountWei - policy.lotWei }],
  ]) {
    assert.equal(
      opensBidV3(policyHash, policy, statement, proved.bidId, amountWei, badOpening),
      false,
      `${tag} TS`
    )
    const evmOpen = (
      await admissionEvm.call(
        'opensBid',
        policyHash,
        policy,
        statement,
        proved.bidId,
        amountWei,
        badOpening.amountWei,
        badOpening.maxPriceWei,
        badOpening.salt,
        badOpening.blind
      )
    ).value
    assert.equal(evmOpen, false, `${tag} EVM`)
    await assert.rejects(() => session.open(m0.bidder, badOpening), /rejected/)
  }

  // Valid open succeeds once; re-open fails
  await session.open(m0.bidder, proved.opening)
  await assert.rejects(() => session.open(m0.bidder, proved.opening), /duplicate/)

  // Clear before deadlineClosed rejected
  await assert.rejects(() => session.clearV3({ deadlineClosed: false }), /deadline/)

  // Finalize succeeds once; double finalize fails
  const res = await session.clearV3({ deadlineClosed: true })
  assert.equal(res.collectedWei, amountWei)
  await assert.rejects(() => session.clearV3({ deadlineClosed: true }), /single finalization/)
})

test('v3 A1 | boundaries N=1, N=8, N=11, 1 wei lot & launchCap tightening (12 -> 11 wei)', async () => {
  for (const [amount, cap] of [
    [1n, 1n],
    [1n, 8n],
    [8n, 8n],
    [7n, 11n],
    [11n, 11n],
  ]) {
    const { policy, policyHash, members } = makeCustomPolicy(`bound-${amount}-${cap}`, [
      { bidder: WALLETS[0], capWei: cap },
    ], { launchCapWei: cap, lotWei: 1n })
    const m = members[0]
    const p = proveBidV3(
      policy,
      m,
      { bidder: m.bidder, amountWei: amount, maxPriceWei: 10n ** 12n },
      { drawBytes32: deterministicDraw(`bound.${amount}.${cap}`) }
    )
    assert.equal(verifyBidV3(policyHash, policy, p.publicBid.statement, p.publicBid.path, p.publicBid.proof), true)
    assert.equal(
      (
        await admissionEvm.call(
          'verifyBid',
          policyHash,
          policy,
          p.publicBid.statement,
          p.publicBid.path,
          p.publicBid.proof
        )
      ).value,
      true
    )
  }

  // Tighten launchCap from 12 wei to 11 wei (same proof length!)
  const { policy: pol12, policyHash: p12, members: m12 } = makeCustomPolicy(
    'tighten',
    [{ bidder: WALLETS[0], capWei: 20n }],
    { launchCapWei: 12n, lotWei: 1n }
  )
  const p = proveBidV3(
    pol12,
    m12[0],
    { bidder: WALLETS[0], amountWei: 12n, maxPriceWei: 10n ** 12n },
    { drawBytes32: deterministicDraw('tighten12') }
  )
  assert.equal(verifyBidV3(p12, pol12, p.publicBid.statement, p.publicBid.path, p.publicBid.proof), true)
  const pol11 = { ...pol12, launchCapWei: 11n }
  const p11 = policyHashV3(pol11)
  assert.equal(
    verifyBidV3(p11, pol11, { ...p.publicBid.statement, policyHash: p11 }, p.publicBid.path, p.publicBid.proof),
    false
  )
  assert.equal(
    (
      await admissionEvm.call(
        'verifyBid',
        p11,
        pol11,
        { ...p.publicBid.statement, policyHash: p11 },
        p.publicBid.path,
        p.publicBid.proof
      )
    ).value,
    false
  )
})

test('v3 A1 | partial unrevealed, all unrevealed (B=0), dust, lowest price tier rejection, near-threshold migration', async () => {
  const members3 = [
    { bidder: WALLETS[0], capWei: 200_000_000_000_000_000n },
    { bidder: WALLETS[1], capWei: 200_000_000_000_000_000n },
    { bidder: WALLETS[2], capWei: 200_000_000_000_000_000n },
  ]
  const amt = 100_000_000_000_000_000n

  // 1. Partial unrevealed (2 of 3 open -> 1 bond forfeit, total proof inapplicable)
  {
    const { policy, members } = makeCustomPolicy('partial-unrev', members3)
    const s = createV3Session(policy, { evmAdmission: admissionEvm, evmSettlement: settlementEvm })
    const proved = members.map((m, i) =>
      proveBidV3(
        policy,
        m,
        { bidder: m.bidder, amountWei: amt, maxPriceWei: 10n ** 12n },
        { drawBytes32: deterministicDraw(`pu.${i}`) }
      )
    )
    for (let i = 0; i < 3; i++) await s.admit(members[i].bidder, proved[i].publicBid, amt)
    s.freeze()
    await s.open(members[0].bidder, proved[0].opening)
    await s.open(members[1].bidder, proved[1].opening)
    const out = await s.clearV3({ deadlineClosed: true })
    assert.equal(out.forfeitedWei, policy.bondWei)
    assert.equal(out.fills[2].reason, 'unrevealed')
    assert.equal(out.fills[2].commitment, proved[2].bidId)
    assert.equal(out.fills[2].refundWei, amt)
    assert.equal(out.settlementEvmVerified, true)
    assert.equal(out.totalProofEligible, false)
  }

  // 2. All unrevealed (B = 0 -> refund/forfeit only, no settlement EVM call)
  {
    const { policy, members } = makeCustomPolicy('all-unrev', members3)
    const s = createV3Session(policy, { evmSettlement: settlementEvm })
    for (let i = 0; i < 3; i++) {
      const p = proveBidV3(
        policy,
        members[i],
        { bidder: members[i].bidder, amountWei: amt, maxPriceWei: 10n ** 12n },
        { drawBytes32: deterministicDraw(`au.${i}`) }
      )
      await s.admit(members[i].bidder, p.publicBid, amt)
    }
    s.freeze()
    const out = await s.clearV3({ deadlineClosed: true })
    assert.equal(out.collectedWei, 0n)
    assert.equal(out.settlementRoot, null)
    assert.equal(out.forfeitedWei, 3n * policy.bondWei)
    assert.equal(out.settlementEvmVerified, false)
    assert.equal(out.totalProofEligible, false)
  }

  // 3. Dust rejection (y = 1n -> all dust, collectedWei = 0n, 0 forfeits)
  {
    const { policy, members } = makeCustomPolicy('dust', members3, { y: 1n })
    const s = createV3Session(policy, { evmSettlement: settlementEvm })
    const proved = members.map((m, i) =>
      proveBidV3(
        policy,
        m,
        { bidder: m.bidder, amountWei: amt, maxPriceWei: 10n ** 12n },
        { drawBytes32: deterministicDraw(`dust.${i}`) }
      )
    )
    for (let i = 0; i < 3; i++) await s.admit(members[i].bidder, proved[i].publicBid, amt)
    s.freeze()
    for (let i = 0; i < 3; i++) await s.open(members[i].bidder, proved[i].opening)
    const out = await s.clearV3({ deadlineClosed: true })
    assert.equal(out.collectedWei, 0n)
    assert.equal(out.forfeitedWei, 0n)
    assert.ok(out.fills.every((f) => f.reason === 'dust'))
    assert.equal(out.totalProofEligible, false)
  }

  // 4. Lowest price tier rejection + requote
  {
    const { policy, members } = makeCustomPolicy('limit-reject', members3)
    const s = createV3Session(policy, { evmSettlement: settlementEvm })
    const prices = [1n, 10n ** 12n, 10n ** 12n]
    const proved = members.map((m, i) =>
      proveBidV3(
        policy,
        m,
        { bidder: m.bidder, amountWei: amt, maxPriceWei: prices[i] },
        { drawBytes32: deterministicDraw(`lim.${i}`) }
      )
    )
    for (let i = 0; i < 3; i++) await s.admit(members[i].bidder, proved[i].publicBid, amt)
    s.freeze()
    for (let i = 0; i < 3; i++) await s.open(members[i].bidder, proved[i].opening)
    const out = await s.clearV3({ deadlineClosed: true })
    assert.equal(out.fills[0].reason, 'limit')
    assert.equal(out.fills[0].amountWei, 0n)
    assert.equal(out.fills[0].refundWei, amt)
    assert.equal(out.collectedWei, 2n * amt)
    assert.equal(out.forfeitedWei, 0n)
    assert.equal(out.settlementEvmVerified, true)
    assert.equal(out.totalProofEligible, false)
  }

  // 5. Near-threshold pro rata redistribution + migrate = true
  {
    const threshold = 250_000_000_000_000_000n // 0.25 BNB < 0.30 BNB total demand
    const { policy, members } = makeCustomPolicy('near-threshold', members3, { threshold })
    const s = createV3Session(policy, { evmSettlement: settlementEvm })
    const proved = members.map((m, i) =>
      proveBidV3(
        policy,
        m,
        { bidder: m.bidder, amountWei: amt, maxPriceWei: 10n ** 12n },
        { drawBytes32: deterministicDraw(`mig.${i}`) }
      )
    )
    for (let i = 0; i < 3; i++) await s.admit(members[i].bidder, proved[i].publicBid, amt)
    s.freeze()
    for (let i = 0; i < 3; i++) await s.open(members[i].bidder, proved[i].opening)
    const out = await s.clearV3({ deadlineClosed: true })
    assert.equal(out.collectedWei, threshold)
    assert.equal(out.migrated, true)
    assert.equal(out.principalRefunds, 50_000_000_000_000_000n)
    assert.equal(out.settlementEvmVerified, true)
    assert.equal(out.totalProofEligible, false)
  }
})

test('v3 A2 | fresh CSPRNG produces distinct bidId I for identical input & replayV3 rejects 1-bit flip and private leaks', async () => {
  const { policy, policyHash, members } = makeCustomPolicy('a2-csprng', [
    { bidder: WALLETS[0], capWei: 200_000_000_000_000_000n },
    { bidder: WALLETS[1], capWei: 200_000_000_000_000_000n },
    { bidder: WALLETS[2], capWei: 200_000_000_000_000_000n },
  ])
  const amountWei = 150_000_000_000_000_000n
  const p1 = proveBidV3(policy, members[0], { bidder: WALLETS[0], amountWei, maxPriceWei: 10n ** 12n })
  const p2 = proveBidV3(policy, members[0], { bidder: WALLETS[0], amountWei, maxPriceWei: 10n ** 12n })
  assert.notEqual(p1.bidId, p2.bidId)
  assert.notEqual(p1.publicBid.statement.amount.x, p2.publicBid.statement.amount.x)

  const artifact = JSON.parse(
    readFileSync(new URL('../exports/admission_v3.json', import.meta.url), 'utf8')
  )
  const calldata = encodeFunctionData({
    abi: artifact.abi,
    functionName: 'verifyBid',
    args: [policyHash, policy, p1.publicBid.statement, p1.publicBid.path, p1.publicBid.proof],
  })
  const exportDoc = {
    version: 'BlindCurve/PublicBidV3/1',
    policyHash,
    bidId: p1.bidId,
    policy: Object.fromEntries(
      Object.entries(policy).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])
    ),
    statement: {
      policyHash: p1.publicBid.statement.policyHash,
      bidder: p1.publicBid.statement.bidder,
      capWei: p1.publicBid.statement.capWei.toString(),
      amount: {
        x: p1.publicBid.statement.amount.x.toString(),
        y: p1.publicBid.statement.amount.y.toString(),
      },
      limitCommitment: p1.publicBid.statement.limitCommitment,
    },
    path: p1.publicBid.path,
    proof: p1.publicBid.proof.map((part) => ({
      bit: { x: part.bit.x.toString(), y: part.bit.y.toString() },
      e0: part.e0.toString(),
      z0: part.z0.toString(),
      e1: part.e1.toString(),
      z1: part.z1.toString(),
    })),
    calldata,
  }

  const okReplay = await replayPublicBidV3(exportDoc)
  assert.equal(okReplay.ok, true)
  assert.equal(okReplay.tsValid, true)
  assert.equal(okReplay.evmValid, true)
  assert.ok(okReplay.evmGas > 0)

  // Flip 1 bit in proof[0].z0 -> both TS and EVM reject
  const tamperedDoc = structuredClone(exportDoc)
  tamperedDoc.proof[0].z0 = (BigInt(tamperedDoc.proof[0].z0) ^ 1n).toString()
  tamperedDoc.calldata = encodeFunctionData({
    abi: artifact.abi,
    functionName: 'verifyBid',
    args: [
      policyHash,
      policy,
      p1.publicBid.statement,
      p1.publicBid.path,
      [{ ...p1.publicBid.proof[0], z0: p1.publicBid.proof[0].z0 ^ 1n }, ...p1.publicBid.proof.slice(1)],
    ],
  })
  const badReplay = await replayPublicBidV3(tamperedDoc)
  assert.equal(badReplay.ok, false)
  assert.equal(badReplay.tsValid, false)
  assert.equal(badReplay.evmValid, false)

  // Private field leak is rejected
  await assert.rejects(() => replayPublicBidV3({ ...exportDoc, salt: p1.opening.salt }), /Private field/)
})

test('v3 A3 | receipt_v3.json verifies independently on TS + EVM & negative total receipt matrix rejects every forgery', async () => {
  const verified = await verifyReceiptFile()
  assert.equal(verified.scenarios['4STOCK'].evmAdmissionsPassed, 51)
  assert.equal(verified.scenarios['MEME'].evmAdmissionsPassed, 51)
  assert.ok(verified.scenarios['4STOCK'].verifyTotalGas > 0)
  assert.ok(verified.scenarios['MEME'].verifyTotalGas > 0)

  // Build small 3-wallet full-fill batch for fast exhaustive negative matrix (TS + EVM)
  const { policy, policyHash, routes, members } = makeCustomPolicy('a3-neg', [
    { bidder: WALLETS[0], capWei: 200_000_000_000_000_000n },
    { bidder: WALLETS[1], capWei: 200_000_000_000_000_000n },
    { bidder: WALLETS[2], capWei: 200_000_000_000_000_000n },
  ])
  const session = createV3Session(policy, { routes, evmAdmission: admissionEvm, evmSettlement: settlementEvm })
  const amounts = [100_000_000_000_000_000n, 120_000_000_000_000_000n, 150_000_000_000_000_000n]
  const proved = members.map((m, i) =>
    proveBidV3(
      policy,
      m,
      { bidder: m.bidder, amountWei: amounts[i], maxPriceWei: 10n ** 12n },
      { drawBytes32: deterministicDraw(`a3.${i}`) }
    )
  )
  for (let i = 0; i < 3; i++) await session.admit(members[i].bidder, proved[i].publicBid, amounts[i])
  const frozen = session.freeze()
  for (let i = 0; i < 3; i++) await session.open(members[i].bidder, proved[i].opening)
  const cleared = await session.clearV3({ deadlineClosed: true })
  assert.equal(cleared.totalProofEligible, true)

  const batch = {
    launchId: policy.launchId,
    epoch: policy.epoch,
    eligibilityRoot: policy.root,
    settlementRoot: cleared.settlementRoot,
    collectedWei: cleared.collectedWei,
    tokensOut: cleared.tokensOut,
    migrate: cleared.migrated,
  }
  const totalRes = proveTotalV3({
    policy,
    routes,
    batch,
    tickets: cleared.admittedPublic,
    sumBlindModQ: cleared.totalProofSumBlind,
    fullFillPreconditionsMet: true,
    drawBytes32: deterministicDraw('a3.total'),
  })
  assert.equal(totalRes.applicable, true)

  const pinned = {
    policyHash,
    ticketRoot: frozen.ticketRoot,
    ticketCount: 3,
  }
  const statements = cleared.admittedPublic.map((t) => t.statement)

  // Baseline valid
  assert.equal(
    verifyTotalV3(pinned, policy, routes, batch, cleared.admittedPublic, totalRes.proof).ok,
    true
  )
  const evmOk = await totalEvm.call(
    'verifyTotal',
    {
      policyHash: pinned.policyHash,
      ticketRoot: pinned.ticketRoot,
      ticketCount: BigInt(pinned.ticketCount),
    },
    policy,
    routes,
    batch,
    statements,
    totalRes.proof
  )
  assert.equal(evmOk.value[0], true)
  assert.equal(evmOk.value[1], totalRes.routeDigest)

  async function expectTotalReject(name, pin, pol, rts, bch, tks, prf) {
    const ts = verifyTotalV3(pin, pol, rts, bch, tks, prf)
    const evm = await totalEvm.call(
      'verifyTotal',
      {
        policyHash: pin.policyHash,
        ticketRoot: pin.ticketRoot,
        ticketCount: BigInt(pin.ticketCount),
      },
      pol,
      rts,
      bch,
      tks.map((t) => t.statement),
      prf
    )
    assert.equal(ts.ok, false, `${name} should fail TS`)
    assert.equal(evm.value[0], false, `${name} should fail EVM`)
  }

  // Missing 1 wallet
  await expectTotalReject(
    'missingWallet',
    pinned,
    policy,
    routes,
    batch,
    cleared.admittedPublic.slice(0, 2),
    totalRes.proof
  )
  // B + 1 wei
  await expectTotalReject(
    'BPlusOneWei',
    pinned,
    policy,
    routes,
    { ...batch, collectedWei: batch.collectedWei + 1n },
    cleared.admittedPublic,
    totalRes.proof
  )
  // T + 1 atom
  await expectTotalReject(
    'TPlusOneAtom',
    pinned,
    policy,
    routes,
    { ...batch, tokensOut: batch.tokensOut + 1n },
    cleared.admittedPublic,
    totalRes.proof
  )
  // Different epoch
  await expectTotalReject(
    'wrongEpoch',
    pinned,
    { ...policy, epoch: policy.epoch + 1n },
    routes,
    { ...batch, epoch: batch.epoch + 1n },
    cleared.admittedPublic,
    totalRes.proof
  )
  // Different module address
  await expectTotalReject(
    'wrongModule',
    pinned,
    policy,
    { ...routes, vault: WALLETS[3] },
    batch,
    cleared.admittedPublic,
    totalRes.proof
  )
  // Different settlementRoot
  await expectTotalReject(
    'wrongSettlementRoot',
    pinned,
    policy,
    routes,
    { ...batch, settlementRoot: label('forged-settlement-root') },
    cleared.admittedPublic,
    totalRes.proof
  )
  // 1-bit flipped z & non-canonical z & infinity A
  await expectTotalReject(
    'flippedZ',
    pinned,
    policy,
    routes,
    batch,
    cleared.admittedPublic,
    { ...totalRes.proof, z: totalRes.proof.z ^ 1n }
  )
  await expectTotalReject(
    'zeroZ',
    pinned,
    policy,
    routes,
    batch,
    cleared.admittedPublic,
    { ...totalRes.proof, z: 0n }
  )
  await expectTotalReject(
    'nonCanonicalZ',
    pinned,
    policy,
    routes,
    batch,
    cleared.admittedPublic,
    { ...totalRes.proof, z: BN254_Q }
  )
  await expectTotalReject(
    'infinityA',
    pinned,
    policy,
    routes,
    batch,
    cleared.admittedPublic,
    { ...totalRes.proof, A: { x: 0n, y: 0n } }
  )

  // Inapplicable preconditions: n < 3 and partial-fill refusal
  const tooSmall = proveTotalV3({
    policy,
    routes,
    batch,
    tickets: cleared.admittedPublic.slice(0, 2),
    sumBlindModQ: cleared.totalProofSumBlind,
    fullFillPreconditionsMet: true,
  })
  assert.equal(tooSmall.applicable, false)

  const partial = proveTotalV3({
    policy,
    routes,
    batch,
    tickets: cleared.admittedPublic,
    sumBlindModQ: cleared.totalProofSumBlind,
    fullFillPreconditionsMet: false,
  })
  assert.equal(partial.applicable, false)
})

test('v3 A1 [P1-1] | concurrent admit/open/clearV3 and freeze-while-admitting are atomic across async EVM awaits', async () => {
  const { policy, members } = makeCustomPolicy('p1-1-atomic', [
    { bidder: WALLETS[0], capWei: 200_000_000_000_000_000n },
    { bidder: WALLETS[1], capWei: 200_000_000_000_000_000n },
  ])
  const amountWei = 100_000_000_000_000_000n
  const maxPriceWei = 10n ** 12n
  const proved0 = proveBidV3(
    policy,
    members[0],
    { bidder: members[0].bidder, amountWei, maxPriceWei },
    { drawBytes32: deterministicDraw('p1-1.m0') }
  )
  const proved1 = proveBidV3(
    policy,
    members[1],
    { bidder: members[1].bidder, amountWei, maxPriceWei },
    { drawBytes32: deterministicDraw('p1-1.m1') }
  )

  const session = createV3Session(policy, { evmAdmission: admissionEvm, evmSettlement: settlementEvm })

  // 1. Concurrent duplicate admit for the same wallet + freeze-while-admitting + caller mutation defense
  const mutablePublicBid = structuredClone(proved0.publicBid)
  const pAdmitA = session.admit(members[0].bidder, mutablePublicBid, amountWei)
  const pAdmitB = session.admit(members[0].bidder, proved0.publicBid, amountWei)
  // Mutate caller input while EVM await is in flight
  mutablePublicBid.statement.limitCommitment = ZERO_BYTES32
  // Freeze while admit is in flight MUST throw
  assert.throws(() => session.freeze(), /in flight/)

  const admitResults = await Promise.allSettled([pAdmitA, pAdmitB])
  assert.equal(admitResults.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(admitResults.filter((r) => r.status === 'rejected').length, 1)
  assert.equal(session.status().admittedCount, 1)
  assert.equal(session.status().admittingInFlight, 0)

  // Rollback check: failed admit must release per-wallet in-flight lock so valid admit can succeed
  let failOnce = true
  const flakyAdmissionEvm = {
    call: async (...args) => {
      if (failOnce) {
        failOnce = false
        throw new Error('transient evm error')
      }
      return admissionEvm.call(...args)
    },
  }
  const rollbackSession = createV3Session(policy, {
    evmAdmission: flakyAdmissionEvm,
    evmSettlement: settlementEvm,
  })
  await assert.rejects(() => rollbackSession.admit(members[1].bidder, proved1.publicBid, amountWei), /transient/)
  assert.equal(rollbackSession.status().admittingInFlight, 0)
  await rollbackSession.admit(members[1].bidder, proved1.publicBid, amountWei)
  assert.equal(rollbackSession.status().admittedCount, 1)

  const frozen = session.freeze()
  assert.equal(frozen.ticketCount, 1)
  assert.deepEqual(frozen.wallets, [members[0].bidder])
  const frozenRoot = frozen.ticketRoot

  // 2. Concurrent duplicate open for the same wallet + clearV3-while-opening + caller mutation defense
  const mutableOpening = { ...proved0.opening }
  const pOpenA = session.open(members[0].bidder, mutableOpening)
  const pOpenB = session.open(members[0].bidder, proved0.opening)
  mutableOpening.maxPriceWei = 1n
  await assert.rejects(() => session.clearV3({ deadlineClosed: true }), /in flight/)

  const openResults = await Promise.allSettled([pOpenA, pOpenB])
  assert.equal(openResults.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(openResults.filter((r) => r.status === 'rejected').length, 1)
  assert.equal(session.status().openedCount, 1)
  assert.equal(session.status().openingInFlight, 0)

  // 3. Concurrent duplicate clearV3 -> strictly 1 succeeds, frozen roster/count/I unchanged
  const clearResults = await Promise.allSettled([
    session.clearV3({ deadlineClosed: true }),
    session.clearV3({ deadlineClosed: true }),
  ])
  assert.equal(clearResults.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(clearResults.filter((r) => r.status === 'rejected').length, 1)
  const cleared = clearResults.find((r) => r.status === 'fulfilled').value
  assert.equal(cleared.ticketRoot, frozenRoot)
  assert.equal(cleared.ticketCount, 1)
  assert.equal(cleared.fills[0].commitment, proved0.bidId)
  assert.equal(cleared.collectedWei, amountWei)

  // 4. Rollback on failed clearV3 leaves session in frozen phase for clean retry
  let failSettleOnce = true
  const flakySettlementEvm = {
    call: async (...args) => {
      if (failSettleOnce) {
        failSettleOnce = false
        throw new Error('transient settle failure')
      }
      return settlementEvm.call(...args)
    },
  }
  const sRetry = createV3Session(policy, {
    evmAdmission: admissionEvm,
    evmSettlement: flakySettlementEvm,
  })
  await sRetry.admit(members[0].bidder, proved0.publicBid, amountWei)
  sRetry.freeze()
  await sRetry.open(members[0].bidder, proved0.opening)
  await assert.rejects(() => sRetry.clearV3({ deadlineClosed: true }), /transient settle/)
  assert.equal(sRetry.status().phase, 'frozen')
  const retryCleared = await sRetry.clearV3({ deadlineClosed: true })
  assert.equal(retryCleared.collectedWei, amountWei)
  assert.equal(sRetry.status().phase, 'cleared')
})

test('v3 A1 [P1-2] | clearV3 rejects omitted or false deadlineClosed on unrevealed bids and forfeits only on explicit true', async () => {
  const { policy, members } = makeCustomPolicy('p1-2-deadline', [
    { bidder: WALLETS[0], capWei: 200_000_000_000_000_000n },
    { bidder: WALLETS[1], capWei: 200_000_000_000_000_000n },
  ])
  const amountWei = 100_000_000_000_000_000n
  const maxPriceWei = 10n ** 12n
  const proved0 = proveBidV3(
    policy,
    members[0],
    { bidder: members[0].bidder, amountWei, maxPriceWei },
    { drawBytes32: deterministicDraw('p1-2.m0') }
  )
  const proved1 = proveBidV3(
    policy,
    members[1],
    { bidder: members[1].bidder, amountWei, maxPriceWei },
    { drawBytes32: deterministicDraw('p1-2.m1') }
  )

  const session = createV3Session(policy, { evmAdmission: admissionEvm, evmSettlement: settlementEvm })
  await session.admit(members[0].bidder, proved0.publicBid, amountWei)
  await session.admit(members[1].bidder, proved1.publicBid, amountWei)
  session.freeze()
  // Leave members[1] unrevealed
  await session.open(members[0].bidder, proved0.opening)

  // Omitted arguments, empty options object, and explicit false MUST ALL be rejected without forfeiting bond
  await assert.rejects(() => session.clearV3(), /deadline/)
  await assert.rejects(() => session.clearV3({}), /deadline/)
  await assert.rejects(() => session.clearV3({ deadlineClosed: false }), /deadline/)
  assert.equal(session.status().phase, 'frozen')

  // Only explicit deadlineClosed === true permits refunding principal and forfeiting bond
  const cleared = await session.clearV3({ deadlineClosed: true })
  assert.equal(cleared.forfeitedWei, policy.bondWei)
  assert.equal(cleared.fills[1].reason, 'unrevealed')
  assert.equal(cleared.fills[1].refundWei, amountWei)
})

test('v3 A3 [P1-3] | verifyReceiptDocument rejects mode swap, missing mode, fullFill=false, altered pinned P/R/n, and accounting/parent tampering', async () => {
  const realReceipt = JSON.parse(
    readFileSync(new URL('../exports/receipt_v3.json', import.meta.url), 'utf8')
  )

  // 1. Mode swap: 4STOCK placed under MEME key (both original mode label and rewritten mode label)
  {
    const swappedRaw = structuredClone(realReceipt)
    swappedRaw.scenarios.MEME = structuredClone(realReceipt.scenarios['4STOCK'])
    await assert.rejects(() => verifyReceiptDocument(swappedRaw), /does not match key/)

    const swappedRelabeled = structuredClone(realReceipt)
    swappedRelabeled.scenarios.MEME = {
      ...structuredClone(realReceipt.scenarios['4STOCK']),
      mode: 'MEME',
    }
    await assert.rejects(() => verifyReceiptDocument(swappedRelabeled), /disagrees with independent trusted reference/)
  }

  // 2. Missing mode (only 4STOCK present, MEME deleted)
  {
    const missingMeme = structuredClone(realReceipt)
    delete missingMeme.scenarios.MEME
    await assert.rejects(() => verifyReceiptDocument(missingMeme), /missing required scenario mode: MEME/)
  }

  // 3. fullFill = false
  {
    const partialFlag = structuredClone(realReceipt)
    partialFlag.scenarios['4STOCK'].fullFill = false
    await assert.rejects(() => verifyReceiptDocument(partialFlag), /fullFill must be strictly true/)
  }

  // 4. Altered pinned P, R, and n inside untrusted receipt JSON
  {
    const badP = structuredClone(realReceipt)
    badP.scenarios['4STOCK'].pinned.policyHash = ZERO_BYTES32
    await assert.rejects(() => verifyReceiptDocument(badP), /pinned\.policyHash disagrees/)

    const badR = structuredClone(realReceipt)
    badR.scenarios['4STOCK'].pinned.ticketRoot = ZERO_BYTES32
    await assert.rejects(() => verifyReceiptDocument(badR), /pinned\.ticketRoot disagrees/)

    const badN = structuredClone(realReceipt)
    badN.scenarios['4STOCK'].pinned.ticketCount = 50
    await assert.rejects(() => verifyReceiptDocument(badN), /pinned\.ticketCount disagrees/)
  }

  // 5. Altered parentSha256
  {
    const badParent = structuredClone(realReceipt)
    badParent.parentSha256.admissionV3 = '0'.repeat(64)
    await assert.rejects(() => verifyReceiptDocument(badParent), /parentSha256\.admissionV3 mismatch/)
  }

  // 6. Non-zero refunds / forfeits and broken B/T accounting
  {
    const badRefund = structuredClone(realReceipt)
    badRefund.scenarios['4STOCK'].accounting.principalRefundsWei = '1'
    await assert.rejects(() => verifyReceiptDocument(badRefund), /principalRefundsWei === 0/)

    const badForfeit = structuredClone(realReceipt)
    badForfeit.scenarios['4STOCK'].accounting.forfeitedWei = '1'
    await assert.rejects(() => verifyReceiptDocument(badForfeit), /forfeitedWei === 0/)

    const badB = structuredClone(realReceipt)
    badB.scenarios['4STOCK'].accounting.collectedWei = (
      BigInt(badB.scenarios['4STOCK'].accounting.collectedWei) + 1n
    ).toString()
    await assert.rejects(() => verifyReceiptDocument(badB), /accounting\.collectedWei !== batch\.collectedWei/)

    const badT = structuredClone(realReceipt)
    badT.scenarios['4STOCK'].accounting.tokensOut = (
      BigInt(badT.scenarios['4STOCK'].accounting.tokensOut) + 1n
    ).toString()
    await assert.rejects(() => verifyReceiptDocument(badT), /accounting\.tokensOut !== batch\.tokensOut/)
  }
})
