import assert from 'node:assert/strict'
import { encodeAbiParameters, encodeFunctionData, keccak256, parseAbiParameters } from 'viem'
import { abi, CHAIN, clear, commit, encodePreview, fixture, hex, hookAbi,
  label, modules, settlementLeaf, tree, uint } from '../dist/index.js'

const zero = hex(uint(0n))
const routes = Object.fromEntries(Object.keys(modules).map((name,i) =>
  [name,hex(uint(BigInt(i+101)).subarray(12))]))
const words = parseAbiParameters('uint256, bytes32, address, uint256, uint256, bytes32, uint256')

export function roster(mode, count = 51, reveals = count) {
  const f = fixture(mode)
  const l = f.launch, tickets = f.tickets.slice(0,count), bids = f.bids.slice(0,reveals)
  const c = clear(l,tickets,bids)
  const leaf = r => settlementLeaf(l,r.commitment,r.bidder,r.amountWei,r.tokenAtoms,r.saltHash)
  const t = tree(c.fills.filter(f=>f.saltHash).map(leaf))
  const rows = c.fills.map((r,i) => ({...r,depositWei:tickets[i].depositWei,
    revealed:r.saltHash !== null,saltHash:r.saltHash ?? zero,eligibilityPath:tickets[i].proof,
    settlementPath:r.saltHash ? t.proof(leaf(r)) : []}))
  const ledger = {capWei:l.capWei,bondWei:l.bondWei,escrow:c.escrow,returned:c.returned,
    forfeitedWei:c.forfeitedWei}
  const batch = {launchId:l.launchId,epoch:l.epoch,eligibilityRoot:l.root,settlementRoot:c.settlementRoot,
    collectedWei:c.collectedWei,tokensOut:c.tokensOut,migrate:c.migrated}
  return {l,bids,tickets,c,batch,ledger,rows}
}

export async function parity(hook, {l,bids,tickets,batch}, original) {
  assert.equal(bids.length,51)
  let bidPasses = 0, gas
  for (const [i,b] of bids.entries()) {
    const args = [l.launchId,b.bidder,b.maxBnbWei,b.maxPriceWei,b.salt,l.epoch]
    const wordsViem = encodeAbiParameters(words,[CHAIN,...args])
    assert.equal(wordsViem,hex(abi(CHAIN,...args)))
    assert.equal(wordsViem.length,450)
    const expected = commit(l,b)
    assert.equal(keccak256(wordsViem),expected)
    assert.equal(tickets[i].commitment,expected)
    const called = await hook.call('commitment',...args)
    assert.equal(called.raw,expected)
    assert.equal(called.input,label('commitment(bytes32,address,uint256,uint256,bytes32,uint256)').slice(0,10)+
      hex(abi(...args)).slice(2))
    const member = await hook.call('eligible',l.root,l.launchId,l.epoch,b.bidder,tickets[i].capWei,tickets[i].proof)
    assert.equal(member.raw,hex(uint(1n)))
    if (!i) gas = {commitment:called.gas,eligibleFirstWallet:member.gas}
    bidPasses++
  }
  const preview = encodePreview(routes,batch)
  const data = encodeFunctionData({abi:hookAbi,functionName:'preview',args:[routes,batch]})
  const payload = encodeAbiParameters(hookAbi[0].inputs,[routes,batch])
  assert.equal(data,'0xebad61de'+payload.slice(2))
  assert.equal(preview.data,data)
  assert.equal(preview.routeDigest,keccak256(encodeAbiParameters(
    [{type:'uint256'},...hookAbi[0].inputs],[CHAIN,routes,batch])))
  assert.deepEqual({...preview,chainId:String(CHAIN)},original.syntheticHook)
  const evm = await hook.call('preview',routes,batch)
  assert.equal(evm.input,data)
  assert.equal(evm.raw,original.syntheticHook.routeDigest)
  return {bidPasses,previewPasses:1,routeDigest:evm.raw,gas:{...gas,preview:evm.gas}}
}

export async function reconcile(verifier,{l,c,batch,ledger,rows},original) {
  const result = await verifier.call('settle',l.pool,batch,ledger,rows)
  const p = c.pool
  const rounding = p.x*p.y-l.pool.x*l.pool.y
  const expected = [p.x,p.y,p.raised,p.threshold,rounding,c.collectedWei,c.tokensOut,c.escrow,c.returned,c.forfeitedWei]
  assert.equal(result.raw,hex(abi(...expected)))
  if (original) {
    const {receipt:r,blindBatch:b} = original, pool = b.finalPoolBeforeExit
    assert.equal(result.raw,hex(abi(...[pool.x,pool.y,pool.raised,pool.threshold,b.curveRounding,
      r.collectedWei,r.tokensOut,b.escrowWei,b.returnedWei,b.forfeitedWei].map(BigInt))))
    assert.equal(batch.settlementRoot,r.settlementRoot)
    assert.equal(batch.eligibilityRoot,r.eligibilityRoot)
    assert.equal(batch.migrate,r.migrate)
  }
  return {settlementGas:result.gas,settlementRoot:batch.settlementRoot,
    verifiedRows:rows.length,returnData:result.raw,roundingWeiAtoms:String(rounding)}
}

export async function invalidSettlement(hook,verifier) {
  const mini = roster('4STOCK',3,2)
  const {l,batch,ledger,rows} = mini
  assert.equal(ledger.forfeitedWei,l.bondWei)
  await reconcile(verifier,mini)
  await hook.revert('preview',{...routes,vault:hex(Buffer.alloc(20))},batch)
  await hook.revert('commitment',l.launchId,rows[0].bidder,0n,1n,zero,l.epoch)
  await verifier.revert('settle',l.pool,batch,{...ledger,returned:ledger.returned+1n},rows)
  await verifier.revert('settle',l.pool,batch,{...ledger,forfeitedWei:0n,returned:ledger.returned+l.bondWei},rows)
  await verifier.revert('settle',l.pool,{...batch,migrate:true},ledger,rows)
  for (const patch of [{eligibilityPath:[zero]},{settlementPath:[zero]},{capWei:1n},
    {saltHash:zero},{refundWei:1n},{tokenAtoms:rows[0].tokenAtoms+1n}]) {
    await verifier.revert('settle',l.pool,batch,ledger,[{...rows[0],...patch},...rows.slice(1)])
  }
  await verifier.revert('settle',l.pool,batch,ledger,[rows[0],rows[0],rows[2]])
}

export async function roundingBounds(verifier) {
  const p = {x:2n**200n+13n,y:2n**240n+31n,threshold:2n**192n,raised:0n}
  const paid = p.threshold, tokens = p.y*paid/(p.x+paid)
  const quote = await verifier.call('quote',p,paid,tokens)
  assert.equal(quote.raw,hex(abi(p.x+paid,p.y-tokens,paid,p.threshold,p.y*paid%(p.x+paid))))
  for (const n of [tokens-1n,tokens+1n]) await verifier.revert('quote',p,paid,n)
  await verifier.revert('quote',p,paid+1n,tokens)
  await verifier.revert('quote',{...p,x:2n**256n-1n},paid,tokens)
}
