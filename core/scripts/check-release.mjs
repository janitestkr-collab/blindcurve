import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sha256 } from '../dist/index.js'

const REPO_ROOT = resolve(import.meta.dirname, '../..')

const PINNED_V1_SHA = '6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9'
const PINNED_V2_SHA = '007a3d807d0a84960d151ebd14590ce83885e694c86ad14756e55f76b2a71b58'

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
])

function readRepoFile(relPath) {
  return readFileSync(resolve(REPO_ROOT, relPath))
}

function assertNoPrivateLeak(val, path = 'root') {
  if (val === null || typeof val !== 'object') return
  if (Array.isArray(val)) {
    val.forEach((v, i) => assertNoPrivateLeak(v, `${path}[${i}]`))
    return
  }
  for (const [k, v] of Object.entries(val)) {
    assert.ok(!FORBIDDEN_PRIVATE_KEYS.has(k), `Forbidden private field "${k}" at ${path}`)
    assertNoPrivateLeak(v, `${path}.${k}`)
  }
}

function main() {
  const manifestRaw = readRepoFile('web/src/data/evidence.json')
  const manifest = JSON.parse(manifestRaw.toString('utf8'))
  assert.equal(manifest.schema, 'BlindCurve/EvidenceManifest/1')
  assert.equal(manifest.chainId, '56')
  assert.equal(manifest.synthetic, true)

  const summary = {
    schema: manifest.schema,
    manifestSha256: sha256(manifestRaw),
    verifiedDate: manifest.verifiedDate,
    artifacts: {},
    crossInvariants: {},
    testCounts: manifest.testCounts,
  }

  // 1. Verify exact byte-for-byte SHA-256 and byte length for all 4 core/web artifact pairs
  const parsedDocs = {}
  for (const [key, entry] of Object.entries(manifest.artifacts)) {
    const coreBuf = readRepoFile(entry.corePath)
    const webBuf = readRepoFile(entry.webPath)
    const coreSha = sha256(coreBuf)
    const webSha = sha256(webBuf)

    assert.equal(coreBuf.length, entry.byteLength, `${key} core byte length drift`)
    assert.equal(webBuf.length, entry.byteLength, `${key} web byte length drift`)
    assert.equal(coreSha, entry.sha256, `${key} core SHA-256 mismatch`)
    assert.equal(webSha, entry.sha256, `${key} web copy SHA-256 mismatch`)
    assert.equal(Buffer.compare(coreBuf, webBuf), 0, `${key} web copy is not verbatim core bytes`)

    const doc = JSON.parse(coreBuf.toString('utf8'))
    assert.equal(doc.version, entry.version, `${key} schema version mismatch`)
    parsedDocs[key] = doc
    summary.artifacts[key] = {
      version: entry.version,
      byteLength: coreBuf.length,
      sha256: coreSha,
      verbatimWebParity: true,
    }
  }

  // 2. Hard-pinned v1 & v2 immutability check
  assert.equal(manifest.artifacts.clearingProof.sha256, PINNED_V1_SHA, 'v1 clearing_proof pinned SHA altered')
  assert.equal(manifest.artifacts.evmZkProof.sha256, PINNED_V2_SHA, 'v2 evm_zk_proof pinned SHA altered')

  // 3. Parent hash chain integrity
  const v1 = parsedDocs.clearingProof
  const v2 = parsedDocs.evmZkProof
  const v3Adm = parsedDocs.admissionV3
  const v3Rec = parsedDocs.receiptV3

  assert.equal(v2.clearingProofSha256, PINNED_V1_SHA)
  assert.equal(v3Adm.parentSha256.clearingProof, PINNED_V1_SHA)
  assert.equal(v3Adm.parentSha256.evmZkProof, PINNED_V2_SHA)
  assert.equal(v3Rec.parentSha256.clearingProof, PINNED_V1_SHA)
  assert.equal(v3Rec.parentSha256.evmZkProof, PINNED_V2_SHA)
  assert.equal(v3Rec.parentSha256.admissionV3, manifest.artifacts.admissionV3.sha256)

  // 4. Zero private leak in v3 public exports
  assertNoPrivateLeak(v3Adm, 'admission_v3.json')
  assertNoPrivateLeak(v3Rec, 'receipt_v3.json')

  // 5. Cross-artifact invariants: v3-capped paid/tokens match v1; 4STOCK escrow & returned smaller by 0.278 BNB; distinct v3 roots
  for (const mode of ['4STOCK', 'MEME']) {
    const sc1 = v1.scenarios.find((s) => s.mode === mode)
    const sc3 = v3Rec.scenarios[mode]
    assert.ok(sc1 && sc3, `Missing ${mode} scenario`)
    const excess = BigInt(sc3.overCapExcessRemovedWei)
    if (mode === '4STOCK') {
      assert.deepEqual(sc3.overCapIndicesInV1, [8, 12, 20, 24, 32, 36, 44])
      assert.equal(excess, 278_000_000_000_000_000n)
    } else {
      assert.deepEqual(sc3.overCapIndicesInV1, [])
      assert.equal(excess, 0n)
    }
    assert.equal(sc3.accounting.collectedWei, sc1.receipt.collectedWei)
    assert.equal(sc3.accounting.tokensOut, sc1.receipt.tokensOut)
    assert.equal(BigInt(sc3.accounting.escrowWei), BigInt(sc1.blindBatch.escrowWei) - excess)
    assert.equal(BigInt(sc3.accounting.returnedWei), BigInt(sc1.blindBatch.returnedWei) - excess)
    assert.equal(sc3.accounting.forfeitedWei, '0')
    assert.equal(sc3.accounting.principalRefundsWei, '0')
    assert.equal(sc3.fullFill, true)
    assert.notEqual(sc3.batch.launchId, sc1.receipt.launchId)
    assert.notEqual(sc3.batch.eligibilityRoot, sc1.receipt.eligibilityRoot)
    assert.notEqual(sc3.batch.settlementRoot, sc1.receipt.settlementRoot)
    assert.notEqual(sc3.routeDigest, sc1.syntheticHook.routeDigest)
  }
  summary.crossInvariants = {
    v1V2PinnedIntact: true,
    parentChainIntact: true,
    noPrivateFieldsInV3Exports: true,
    v3CappedPaidAndAtomsMatchV1: true,
    fourStockOverCapDiffWei: '278000000000000000',
    v3RootsDistinctFromV1: true,
  }

  // 6. Test counts separated honestly
  const tc = manifest.testCounts
  assert.equal(tc.core.v1Engine + tc.core.v2EvmZk + tc.core.v3UnifiedAndTotal, tc.core.total)
  assert.equal(tc.core.passed, tc.core.total)
  assert.equal(tc.web.passed, tc.web.total)

  // 7. No contradictory "uncompiled" copy left in updated web UI components
  for (const rel of [
    'web/src/components/LaunchInspector.tsx',
    'web/src/components/OpenFourPipeline.tsx',
    'web/src/components/AuditProofDialog.tsx',
  ]) {
    const src = readRepoFile(rel).toString('utf8').toLowerCase()
    assert.ok(!src.includes('uncompiled local'), `Contradictory copy remains in ${rel}`)
    assert.ok(!src.includes('uncompiled reference'), `Contradictory copy remains in ${rel}`)
  }

  console.log(JSON.stringify(summary, null, 2))
  console.log('RELEASE_CHECK_PASS')
}

main()
