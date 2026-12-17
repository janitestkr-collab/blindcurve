import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  abi,
  audit,
  clear,
  commit,
  eligibility,
  encodePreview,
  fixture,
  hex,
  label,
  modules,
  seal,
  settlementLeaf,
  tree,
  uint,
  viewKey,
} from '../dist/index.js'
import {
  bidIdV3,
  buildMerkleTree,
  eligibilityLeafV3,
  modQ,
  modulesHashV3,
  normalizeAddress,
  normalizeBytes32,
  opensBidV3,
  policyHashV3,
  proveBidV3,
  ticketLeafV3,
  validatePolicyV3,
  verifyBidV3,
  ZERO_BYTES32,
} from './bidV3.ts'
import { compileAndRun } from './evm.mjs'

export const SYNTHETIC_ROUTES_V3 = Object.fromEntries(
  Object.keys(modules).map((name, i) => [name, hex(uint(BigInt(i + 101)).subarray(12))])
)

let cachedSettlementVerifierPromise = null
async function getDefaultSettlementVerifier() {
  if (!cachedSettlementVerifierPromise) {
    cachedSettlementVerifierPromise = compileAndRun().then((res) => res.contracts.BlindCurveSettlementVerifier)
  }
  return cachedSettlementVerifierPromise
}

export function deterministicDraw(seedLabel) {
  const key = createHmac('sha256', 'BlindCurve.TestPRNG.v3').update(seedLabel).digest()
  let counter = 0n
  return () => {
    const out = createHmac('sha256', key).update(uint(counter++)).digest()
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength)
  }
}

export function createV3Session(policy, { routes = SYNTHETIC_ROUTES_V3, evmAdmission = null, evmSettlement = null } = {}) {
  assert.ok(policy && typeof policy === 'object', 'invalid v3 policy')
  assert.ok(routes && typeof routes === 'object', 'invalid v3 routes')
  const sessionPolicy = Object.freeze({
    launchId: normalizeBytes32(policy.launchId),
    epoch: policy.epoch,
    root: normalizeBytes32(policy.root),
    launchCapWei: policy.launchCapWei,
    lotWei: policy.lotWei,
    bondWei: policy.bondWei,
    x: policy.x,
    y: policy.y,
    raised: policy.raised,
    threshold: policy.threshold,
    modulesHash: normalizeBytes32(policy.modulesHash),
  })
  const sessionRoutes = Object.freeze({ ...routes })
  assert.ok(validatePolicyV3(sessionPolicy), 'invalid v3 policy')
  assert.equal(modulesHashV3(sessionRoutes), sessionPolicy.modulesHash, 'routes modulesHash mismatch')
  const P = policyHashV3(sessionPolicy)

  let phase = 'admitting'
  const admitted = new Map()
  const admittingWallets = new Set()
  let frozenOrder = null
  let ticketRoot = null
  let ticketCount = 0
  const opened = new Map()
  const openingWallets = new Set()
  let finalizedResult = null

  function clonePublicBid(publicBid) {
    assert.ok(publicBid && typeof publicBid === 'object', 'invalid publicBid')
    assert.ok(publicBid.statement && typeof publicBid.statement === 'object', 'invalid publicBid statement')
    assert.ok(
      publicBid.statement.amount && typeof publicBid.statement.amount === 'object',
      'invalid statement amount'
    )
    assert.ok(Array.isArray(publicBid.path), 'invalid publicBid path')
    assert.ok(Array.isArray(publicBid.proof), 'invalid publicBid proof')
    return {
      policyHash: normalizeBytes32(publicBid.policyHash),
      statement: {
        policyHash: normalizeBytes32(publicBid.statement.policyHash),
        bidder: normalizeAddress(publicBid.statement.bidder),
        capWei: publicBid.statement.capWei,
        amount: {
          x: publicBid.statement.amount.x,
          y: publicBid.statement.amount.y,
        },
        limitCommitment: normalizeBytes32(publicBid.statement.limitCommitment),
      },
      path: publicBid.path.map((p) => normalizeBytes32(p)),
      proof: publicBid.proof.map((part) => {
        assert.ok(
          part && typeof part === 'object' && part.bit && typeof part.bit === 'object',
          'invalid proof part'
        )
        return {
          bit: { x: part.bit.x, y: part.bit.y },
          e0: part.e0,
          z0: part.z0,
          e1: part.e1,
          z1: part.z1,
        }
      }),
    }
  }

  function cloneOpening(wallet, opening) {
    assert.ok(opening && typeof opening === 'object', 'invalid opening')
    return {
      bidder: wallet,
      amountWei: opening.amountWei,
      maxPriceWei: opening.maxPriceWei,
      salt: normalizeBytes32(opening.salt),
      blind: opening.blind,
    }
  }

  async function admit(authenticatedWallet, publicBid, privateDepositWei) {
    assert.equal(phase, 'admitting', 'admission closed after freeze')
    const wallet = normalizeAddress(authenticatedWallet)
    assert.ok(!admitted.has(wallet) && !admittingWallets.has(wallet), 'duplicate wallet for policy')

    // Reserve per-wallet in-flight lock synchronously before cloning, validation, or any await.
    admittingWallets.add(wallet)
    try {
      const cloned = clonePublicBid(publicBid)
      const depositWei = privateDepositWei
      assert.equal(wallet, cloned.statement.bidder, 'authenticated wallet mismatch')
      assert.equal(cloned.policyHash, P, 'policy hash mismatch')
      assert.equal(cloned.statement.policyHash, P, 'statement policy hash mismatch')

      const cap =
        cloned.statement.capWei < sessionPolicy.launchCapWei
          ? cloned.statement.capWei
          : sessionPolicy.launchCapWei
      assert.ok(
        typeof depositWei === 'bigint' &&
          depositWei > 0n &&
          depositWei <= cap &&
          depositWei % sessionPolicy.lotWei === 0n,
        'invalid private deposit for policy'
      )

      const tsValid = verifyBidV3(P, sessionPolicy, cloned.statement, cloned.path, cloned.proof)
      assert.equal(tsValid, true, 'v3 admission proof rejected (TypeScript)')

      let evmGas = null
      if (evmAdmission) {
        const evmRes = await evmAdmission.call(
          'verifyBid',
          P,
          sessionPolicy,
          cloned.statement,
          cloned.path,
          cloned.proof
        )
        assert.equal(evmRes.value, true, 'v3 admission proof rejected (EVM)')
        evmGas = evmRes.gas
      }

      assert.equal(phase, 'admitting', 'admission closed after freeze')
      assert.ok(!admitted.has(wallet), 'duplicate wallet for policy')

      const id = bidIdV3(cloned.statement)
      admitted.set(wallet, {
        wallet,
        capWei: cloned.statement.capWei,
        bidId: id,
        statement: cloned.statement,
        path: cloned.path,
        proof: cloned.proof,
        depositWei,
        evmVerifyGas: evmGas,
      })

      return { policyHash: P, wallet, bidId: id, evmVerifyGas: evmGas }
    } finally {
      admittingWallets.delete(wallet)
    }
  }

  function freeze() {
    assert.equal(phase, 'admitting', 'session already frozen or cleared')
    assert.equal(admittingWallets.size, 0, 'cannot freeze while admissions are in flight')
    assert.ok(admitted.size > 0, 'cannot freeze empty roster')
    frozenOrder = [...admitted.keys()].sort()
    const leaves = frozenOrder.map((w) => ticketLeafV3(P, w, admitted.get(w).bidId))
    ticketRoot = buildMerkleTree(leaves).root
    ticketCount = frozenOrder.length
    phase = 'frozen'
    return {
      policyHash: P,
      ticketRoot,
      ticketCount,
      wallets: [...frozenOrder],
    }
  }

  async function open(authenticatedWallet, opening) {
    assert.equal(phase, 'frozen', 'reveal requires frozen session')
    const wallet = normalizeAddress(authenticatedWallet)
    const entry = admitted.get(wallet)
    assert.ok(entry, 'wallet not in frozen roster')
    assert.ok(!opened.has(wallet) && !openingWallets.has(wallet), 'duplicate reveal for wallet')

    // Reserve per-wallet reveal lock synchronously before cloning, validation, or any await.
    openingWallets.add(wallet)
    try {
      const clonedOpening = cloneOpening(wallet, opening)
      const tsOpen = opensBidV3(
        P,
        sessionPolicy,
        entry.statement,
        entry.bidId,
        entry.depositWei,
        clonedOpening
      )
      assert.equal(tsOpen, true, 'v3 reveal rejected (TypeScript)')

      if (evmAdmission) {
        const evmOpen = await evmAdmission.call(
          'opensBid',
          P,
          sessionPolicy,
          entry.statement,
          entry.bidId,
          entry.depositWei,
          clonedOpening.amountWei,
          clonedOpening.maxPriceWei,
          clonedOpening.salt,
          clonedOpening.blind
        )
        assert.equal(evmOpen.value, true, 'v3 reveal rejected (EVM)')
      }

      assert.equal(phase, 'frozen', 'reveal requires frozen session')
      assert.ok(!opened.has(wallet), 'duplicate reveal for wallet')

      opened.set(wallet, clonedOpening)

      return { wallet, bidId: entry.bidId, opened: true }
    } finally {
      openingWallets.delete(wallet)
    }
  }

  async function clearV3({ deadlineClosed, auditKey = viewKey() } = {}) {
    assert.equal(phase, 'frozen', 'clearV3 requires frozen session and single finalization')
    assert.equal(openingWallets.size, 0, 'cannot clear while reveals are in flight')
    assert.equal(
      deadlineClosed,
      true,
      'cannot clear before explicit reveal deadline closes (deadlineClosed === true required)'
    )

    // Reserve phase transition atomically before any await; roll back to frozen on failure.
    phase = 'clearing'
    try {
      const v3Launch = {
        launchId: sessionPolicy.launchId,
        epoch: sessionPolicy.epoch,
        root: sessionPolicy.root,
        bondWei: sessionPolicy.bondWei,
        capWei: sessionPolicy.launchCapWei,
        pool: {
          x: sessionPolicy.x,
          y: sessionPolicy.y,
          raised: sessionPolicy.raised,
          threshold: sessionPolicy.threshold,
        },
      }

      // Derive internal v1 K strictly inside this adapter from verified openings only.
      const internalTickets = []
      const internalReveals = []
      for (const w of frozenOrder) {
        const entry = admitted.get(w)
        const op = opened.get(w)
        if (op) {
          const bid = {
            bidder: w,
            maxBnbWei: op.amountWei,
            maxPriceWei: op.maxPriceWei,
            salt: op.salt,
          }
          internalTickets.push({
            bidder: w,
            capWei: entry.capWei,
            proof: entry.path,
            commitment: commit(v3Launch, bid),
            depositWei: entry.depositWei,
          })
          internalReveals.push(bid)
        } else {
          internalTickets.push({
            bidder: w,
            capWei: entry.capWei,
            proof: entry.path,
            commitment: entry.bidId,
            depositWei: entry.depositWei,
          })
        }
      }

      const engineOut = clear(v3Launch, internalTickets, internalReveals)

      // Verify strict 1:1 correspondence between frozen roster and result rows.
      assert.equal(engineOut.fills.length, frozenOrder.length, 'frozen roster count mismatch')
      for (let i = 0; i < frozenOrder.length; i++) {
        assert.equal(engineOut.fills[i].bidder, frozenOrder[i], 'frozen roster 1:1 wallet mismatch')
      }

      // Replace commitment with v3 bidId I and discard intermediate K-based settlement root.
      const fills = engineOut.fills.map((r) => {
        const entry = admitted.get(r.bidder)
        return {
          ...r,
          commitment: entry.bidId,
        }
      })

      const revealedFills = fills.filter((r) => r.saltHash !== null)
      assert.equal(revealedFills.length, opened.size, 'revealed fill count mismatch')
      const settlementLeaves = revealedFills.map((r) =>
        settlementLeaf(v3Launch, r.commitment, r.bidder, r.amountWei, r.tokenAtoms, r.saltHash)
      )
      const settlementTree = settlementLeaves.length > 0 ? tree(settlementLeaves) : null
      const settlementRoot = settlementTree ? settlementTree.root : null

      // Seal only opened rows under commitment = I and audit against full frozen ticket roster.
      const v3Tickets = frozenOrder.map((w) => {
        const entry = admitted.get(w)
        return {
          bidder: w,
          capWei: entry.capWei,
          proof: entry.path,
          commitment: entry.bidId,
          depositWei: entry.depositWei,
        }
      })
      const envelopes = revealedFills.map((f) => seal(v3Launch, f, auditKey))
      const auditedWallets = audit(
        v3Launch,
        {
          settlementRoot,
          collectedWei: engineOut.collectedWei,
          tokensOut: engineOut.tokensOut,
          revealedCount: opened.size,
        },
        v3Tickets,
        envelopes,
        auditKey
      )
      assert.equal(auditedWallets, opened.size, 'audited wallet count mismatch')

      // Local EVM settlement reconciliation whenever B > 0.
      let settlementEvmGas = null
      let settlementEvmVerified = false
      let routePreview = null
      if (engineOut.collectedWei > 0n) {
        assert.ok(settlementRoot !== null && settlementTree !== null, 'missing settlement root for B > 0')
        const verifier = evmSettlement ?? (await getDefaultSettlementVerifier())
        const rows = fills.map((r) => {
          const entry = admitted.get(r.bidder)
          const isRevealed = r.saltHash !== null
          const leaf = isRevealed
            ? settlementLeaf(v3Launch, r.commitment, r.bidder, r.amountWei, r.tokenAtoms, r.saltHash)
            : null
          return {
            ...r,
            depositWei: entry.depositWei,
            revealed: isRevealed,
            saltHash: r.saltHash ?? ZERO_BYTES32,
            eligibilityPath: entry.path,
            settlementPath: isRevealed ? settlementTree.proof(leaf) : [],
          }
        })
        const batch = {
          launchId: sessionPolicy.launchId,
          epoch: sessionPolicy.epoch,
          eligibilityRoot: sessionPolicy.root,
          settlementRoot,
          collectedWei: engineOut.collectedWei,
          tokensOut: engineOut.tokensOut,
          migrate: engineOut.migrated,
        }
        const ledger = {
          capWei: sessionPolicy.launchCapWei,
          bondWei: sessionPolicy.bondWei,
          escrow: engineOut.escrow,
          returned: engineOut.returned,
          forfeitedWei: engineOut.forfeitedWei,
        }
        const evmRes = await verifier.call('settle', v3Launch.pool, batch, ledger, rows)
        const p = engineOut.pool
        const rounding = p.x * p.y - v3Launch.pool.x * v3Launch.pool.y
        const expectedWords = [
          p.x,
          p.y,
          p.raised,
          p.threshold,
          rounding,
          engineOut.collectedWei,
          engineOut.tokensOut,
          engineOut.escrow,
          engineOut.returned,
          engineOut.forfeitedWei,
        ]
        assert.equal(evmRes.raw, hex(abi(...expectedWords)), 'EVM settlement verifier return mismatch')
        settlementEvmGas = evmRes.gas
        settlementEvmVerified = true
        routePreview = encodePreview(sessionRoutes, batch)
      }

      // Check A3 aggregate total proof eligibility:
      // 3 <= n <= 64, all opened, all 100% full-fill, principal refunds === 0, forfeits === 0, B === sum(a_i)
      const principalRefunds = fills.reduce((acc, r) => acc + r.refundWei, 0n)
      const sumDeposits = frozenOrder.reduce((acc, w) => acc + admitted.get(w).depositWei, 0n)
      const totalProofEligible =
        ticketCount >= 3 &&
        ticketCount <= 64 &&
        opened.size === ticketCount &&
        principalRefunds === 0n &&
        engineOut.forfeitedWei === 0n &&
        engineOut.collectedWei > 0n &&
        engineOut.collectedWei === sumDeposits &&
        fills.every((r) => r.reason === 'filled' && r.amountWei === admitted.get(r.bidder).depositWei)

      let totalProofSumBlind = null
      if (totalProofEligible) {
        let s = 0n
        for (const w of frozenOrder) {
          s = modQ(s + opened.get(w).blind)
        }
        totalProofSumBlind = s
      }

      const admittedPublic = frozenOrder.map((w) => {
        const e = admitted.get(w)
        return {
          wallet: e.wallet,
          capWei: e.capWei,
          bidId: e.bidId,
          statement: e.statement,
          path: e.path,
          proof: e.proof,
          evmVerifyGas: e.evmVerifyGas,
        }
      })

      phase = 'cleared'
      finalizedResult = {
        policyHash: P,
        policy: sessionPolicy,
        routes: sessionRoutes,
        ticketRoot,
        ticketCount,
        admittedCount: ticketCount,
        revealedCount: opened.size,
        unrevealedCount: ticketCount - opened.size,
        fills,
        price: engineOut.price,
        pool: engineOut.pool,
        collectedWei: engineOut.collectedWei,
        tokensOut: engineOut.tokensOut,
        escrow: engineOut.escrow,
        returned: engineOut.returned,
        forfeitedWei: engineOut.forfeitedWei,
        principalRefunds,
        migrated: engineOut.migrated,
        settlementRoot,
        auditedWallets,
        settlementEvmVerified,
        settlementEvmGas,
        routePreview,
        admittedPublic,
        totalProofEligible,
        totalProofSumBlind,
      }
      return finalizedResult
    } catch (err) {
      phase = 'frozen'
      throw err
    }
  }

  return {
    policyHash: P,
    admit,
    freeze,
    open,
    clearV3,
    status: () => ({
      phase,
      policyHash: P,
      admittedCount: admitted.size,
      admittingInFlight: admittingWallets.size,
      ticketRoot,
      ticketCount,
      openedCount: opened.size,
      openingInFlight: openingWallets.size,
    }),
  }
}

// Explicit v3-capped scenario builder: a = min(original, walletCap, launchCap) BEFORE admission.
// Never silently clips user input; records original over-cap excess explicitly for audit comparison vs v1.
export function buildV3CappedScenario(mode, { lotWei = 10n ** 15n, routes = SYNTHETIC_ROUTES_V3 } = {}) {
  const f = fixture(mode)
  const v3LaunchId = label(`BlindCurve.Synthetic.v3.${mode}`)
  const epoch = f.launch.epoch
  const members = f.tickets.map((t) => ({ bidder: t.bidder, capWei: t.capWei }))
  const leaves = members.map((m) => eligibilityLeafV3(v3LaunchId, epoch, m.bidder, m.capWei))
  const eligTree = buildMerkleTree(leaves)

  const policy = {
    launchId: v3LaunchId,
    epoch,
    root: eligTree.root,
    launchCapWei: f.launch.capWei,
    lotWei,
    bondWei: f.launch.bondWei,
    x: f.launch.pool.x,
    y: f.launch.pool.y,
    raised: f.launch.pool.raised,
    threshold: f.launch.pool.threshold,
    modulesHash: modulesHashV3(routes),
  }

  const overCapIndices = []
  let overCapExcessWei = 0n
  const entries = f.bids.map((b, i) => {
    const member = members[i]
    const cap = member.capWei < policy.launchCapWei ? member.capWei : policy.launchCapWei
    const cappedAmount = b.maxBnbWei < cap ? b.maxBnbWei : cap
    if (b.maxBnbWei > cap) {
      overCapIndices.push(i)
      overCapExcessWei += b.maxBnbWei - cap
    }
    const leaf = eligibilityLeafV3(v3LaunchId, epoch, member.bidder, member.capWei)
    return {
      index: i,
      member: { ...member, path: eligTree.proof(leaf) },
      originalAmountWei: b.maxBnbWei,
      cappedAmountWei: cappedAmount,
      maxPriceWei: b.maxPriceWei,
      salt: label(`Synthetic.v3.${mode}.${i}`),
    }
  })

  return {
    mode,
    policy,
    policyHash: policyHashV3(policy),
    routes,
    entries,
    overCapIndices,
    overCapExcessWei,
    v1Fixture: f,
  }
}

export async function runV3CappedScenario(
  mode,
  { evmAdmission = null, evmSettlement = null, order = null, seedPrefix = 'v3-capped' } = {}
) {
  const scenario = buildV3CappedScenario(mode)
  const session = createV3Session(scenario.policy, {
    routes: scenario.routes,
    evmAdmission,
    evmSettlement,
  })

  const orderedEntries = order ? order.map((idx) => scenario.entries[idx]) : scenario.entries
  const proved = []
  for (const item of orderedEntries) {
    const draw = deterministicDraw(`${seedPrefix}.${mode}.${item.index}`)
    const p = proveBidV3(
      scenario.policy,
      item.member,
      {
        bidder: item.member.bidder,
        amountWei: item.cappedAmountWei,
        maxPriceWei: item.maxPriceWei,
      },
      { drawBytes32: draw, salt: item.salt }
    )
    await session.admit(item.member.bidder, p.publicBid, item.cappedAmountWei)
    proved.push({ item, ...p })
  }

  const frozen = session.freeze()

  for (const p of proved) {
    await session.open(p.item.member.bidder, p.opening)
  }

  const cleared = await session.clearV3({ deadlineClosed: true })
  return { scenario, frozen, cleared }
}
