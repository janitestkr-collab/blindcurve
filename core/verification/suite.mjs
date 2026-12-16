import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { sha256 } from '../dist/index.js'
import { compileAndRun } from './evm.mjs'
import { invalidSettlement, parity, reconcile, roster, roundingBounds } from './settlement.mjs'
import { admission, boundaries } from './admission.mjs'

const pinned = '6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9'
const original = new URL('../exports/clearing_proof.json',import.meta.url)
const snapshot = new URL('../exports/evm_zk_proof.json',import.meta.url)
const benchmark = new URL('./benchmark.json',import.meta.url)
const json = v => JSON.stringify(v,null,2)+'\n'
const read = path => readFileSync(path,'utf8')

export async function runSuite(run,action='check') {
  const raw = read(original)
  assert.equal(sha256(raw),pinned)
  const fixtures = JSON.parse(raw).scenarios
  assert.deepEqual(fixtures.map(s=>s.mode),['4STOCK','MEME'])
  let compiled
  await run('solc | zero diagnostics, init code returns all three pinned runtime binaries',async()=>{
    compiled = await compileAndRun()
  })
  const {contracts:{BlindCurveHook:hook,BlindCurveSettlementVerifier:settlement,BlindCurveBidProof:zk},
    compiler} = compiled
  const results = {}, timings = {}
  let bidPasses = 0, previewPasses = 0
  for (const scenario of fixtures) {
    const {mode} = scenario
    const data = roster(mode)
    const out = results[mode] = {}
    await run(mode+' | 51 seven-word bids, Merkle paths and 6-module preview match viem and EVM',async()=>{
      out.parity = await parity(hook,data,scenario)
      bidPasses += out.parity.bidPasses
      previewPasses += out.parity.previewPasses
    })
    await run(mode+' | EVM settlement returns the exact fixture pool, totals and rounding',async()=>{
      out.settlement = await reconcile(settlement,data,scenario)
    })
    await run(mode+' | BN254 hidden bid verification, tamper rejection and private opening',async()=>{
      const {timing,record} = await admission(zk,data,mode)
      out.zk = record
      timings[mode] = timing
    })
  }
  await run('EVM | bond forfeiture, bad paths, altered settlement, invalid inputs and escrow',
    ()=>invalidSettlement(hook,settlement))
  await run('EVM | 512-bit intermediate product, threshold and one-atom rounding errors',
    ()=>roundingBounds(settlement))
  await run('BN254 | one wei, exact cap, power-of-two and non-power-of-two boundaries',
    ()=>boundaries(zk,roster('4STOCK',1)))
  await run('reproducibility | frozen fixture, deterministic public proofs, gas and bytecode',()=>{
    assert.equal(sha256(read(original)),pinned)
    assert.equal(bidPasses,102)
    assert.equal(previewPasses,2)
    const data = {version:'BlindCurve/EVM-ZK/1',synthetic:true,chainId:56,clearingProofSha256:pinned,
      compiler,previewSelector:'0xebad61de',
      execution:'EthereumJS Cancun runtime gas only, chain ID 56, warm ECADD/ECMUL, no RPC',
      viem:{bidPasses,previewPasses,totalPasses:bidPasses+previewPasses},
      scheme:'BN254 Pedersen, weighted-bit Schnorr OR, Keccak Fiat-Shamir, public Merkle eligibility',
      scope:'Two synthetic v2 bids. The legacy Keccak opening is checked privately, outside the range proof.',
      scenarios:results}
    const inputSha256 = sha256(json(data))
    // Measure separately so runtime noise can never change a deterministic export.
    if (action === 'measure') writeFileSync(benchmark,json({inputSha256,node:process.version,timings}))
    const reference = JSON.parse(read(benchmark))
    assert.equal(reference.inputSha256,inputSha256,'proof inputs changed, run npm run measure:evm')
    for (const s of fixtures) {
      const m = reference.timings[s.mode]
      for (const key of ['proveMs','tsVerifyMs','evmVerifyMs']) assert.ok(m[key]>0 && m[key]<15000)
    }
    const output = json({...data,referenceMeasurement:reference})
    if (action === 'export' || action === 'measure') writeFileSync(snapshot,output)
    else assert.equal(sha256(read(snapshot)),sha256(output),'evm_zk_proof.json drift')
    console.log('evm_zk_proof.json SHA-256',sha256(output))
  })
}

if (import.meta.main) {
  const action = process.argv[2] ?? 'check'
  assert.ok(['measure','export','check'].includes(action))
  await runSuite(async(name,fn)=>{ await fn(); console.log('PASS',name) },action)
}
