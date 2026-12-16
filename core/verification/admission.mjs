import assert from 'node:assert/strict'
import { bn254 } from '@noble/curves/bn254.js'
import { keccak256 } from 'viem'
import { allowlist, bytes, commit, eligibility, label } from '../dist/index.js'
import { bidId, opensBid, proveBid, verifyBid } from './bidProof.ts'

const Q = bn254.G1.Point.Fn.ORDER
const seed = name => bytes(label('Synthetic.BlindCurve.Proof.'+name),32)
const elapsed = start => Math.round((performance.now()-start)*100)/100

export async function admission(contract,{l,bids,tickets},mode) {
  const b = bids[0], t = tickets[0], lotWei = 10n**15n
  assert.ok(bids.every(b=>b.maxBnbWei % lotWei === 0n))
  const policy = {...l,lotWei}
  let start = performance.now()
  const {publicBid:{statement:s,path,proof},blind} = proveBid(policy,t,b,seed(mode))
  const proveMs = elapsed(start)
  assert.equal(s.legacy,t.commitment)
  assert.equal((await contract.call('bidId',s)).raw,bidId(s))
  const matrix = {}
  async function row(name,statement,siblings,parts,expected) {
    start = performance.now()
    const ts = verifyBid(statement,siblings,parts)
    const tsVerifyMs = elapsed(start)
    start = performance.now()
    const result = await contract.call('verifyBid',statement,siblings,parts)
    const evmVerifyMs = elapsed(start)
    matrix[name] = {expected,typescript:ts,evm:result.value}
    assert.equal(ts,expected,name+' (TypeScript)')
    assert.equal(result.value,expected,name+' (EVM)')
    return {result,tsVerifyMs,evmVerifyMs}
  }
  const {result,tsVerifyMs,evmVerifyMs} = await row('valid',s,path,proof,true)
  const timing = {proveMs,tsVerifyMs,evmVerifyMs}
  console.log(mode,'ZK timings (ms)',timing)
  assert.ok(proveMs+tsVerifyMs+evmVerifyMs < 15000,'proof + both verifiers exceeded 15s')
  const first = patch => [{...proof[0],...patch},...proof.slice(1)]
  await row('alteredResponse',s,path,first({z0:(proof[0].z0+1n)%Q}),false)
  await row('nonCanonicalChallenge',s,path,first({e0:proof[0].e0+Q}),false)
  await row('shortProof',s,path,proof.slice(1),false)
  await row('wrongPath',s,tickets[1].proof,proof,false)
  await row('wrongWallet',{...s,bidder:bids[1].bidder},path,proof,false)
  await row('wrongEpoch',{...s,epoch:s.epoch+1n},path,proof,false)
  await row('wrongLegacy',{...s,legacy:tickets[1].commitment},path,proof,false)
  await row('changedLot',{...s,lotWei:lotWei+1n},path,proof,false)
  await row('lowerLaunchCap',{...s,launchCapWei:b.maxBnbWei-1n},path,proof,false)
  // Present an actual over-cap C and matching K to BOTH verifiers, independently
  // of the prover guard. Keeping the valid transcript cannot authorize that C.
  const over = {...b,maxBnbWei:s.capWei+1n}
  const Point = bn254.G1.Point
  const amount = Point.fromAffine(s.amount).add(Point.BASE.multiply(over.maxBnbWei-b.maxBnbWei)).toAffine()
  const overStatement = {...s,legacy:commit(l,over),amount}
  assert.throws(()=>proveBid(policy,t,over,seed(mode)),/over cap/)
  assert.throws(()=>proveBid(policy,t,{...b,maxBnbWei:b.maxBnbWei-1n}),/off lot/)
  await row('overCapByOneWei',overStatement,path,proof,false)
  const malformed = first({bit:{x:1n,y:1n}})
  assert.equal(verifyBid(s,path,malformed),false)
  await contract.revert('verifyBid',s,path,malformed)
  matrix.offCurve = {expected:false,typescript:false,evm:'revert'}
  async function open(name,statement,bid,r,expected) {
    const ts = opensBid(statement,bid,r)
    const evm = (await contract.call('opensBid',statement,bid.maxBnbWei,bid.maxPriceWei,bid.salt,r)).value
    assert.equal(ts,expected)
    assert.equal(evm,expected)
    matrix[name] = {expected,typescript:ts,evm}
  }
  await open('privateOpening',s,b,blind,true)
  await open('wrongBlind',s,b,blind+1n,false)
  await open('overCapOpening',overStatement,over,blind,false)
  const different = {...b,maxBnbWei:b.maxBnbWei-lotWei}
  await open('mismatchedCommitments',{...s,legacy:commit(l,different)},different,blind,false)
  return {timing,record:{bidId:bidId(s),lotWei:String(lotWei),partCount:proof.length,verifyGas:result.gas,
    verifyCalldata:result.input,calldataKeccak:keccak256(result.input),matrix}}
}

export async function boundaries(contract,{l,bids}) {
  for (const [amount,cap] of [[1n,1n],[1n,8n],[8n,8n],[11n,11n],[7n,11n]]) {
    const b = {...bids[0],maxBnbWei:amount}
    const member = {bidder:b.bidder,capWei:cap}
    const list = allowlist(l,[member])
    const policy = {...l,root:list.root}
    const t = {...member,proof:list.proof(eligibility(l,member))}
    const {publicBid:{statement:s,path,proof}} = proveBid(policy,t,b,seed('boundary'))
    assert.ok(verifyBid(s,path,proof))
    assert.equal((await contract.call('verifyBid',s,path,proof)).value,true)
    assert.throws(()=>proveBid(policy,t,{...b,maxBnbWei:cap+1n}),/over cap/)
    assert.throws(()=>proveBid(policy,t,{...b,maxBnbWei:0n}),/empty bid/)
  }
  // Same authenticated wallet and proof length. A real proof for 12 wei with a
  // 12-wei launch cap must not pass at 11 wei, even with the original Merkle path.
  const b = {...bids[0],maxBnbWei:12n}
  const t = {bidder:b.bidder,capWei:20n,proof:[]}
  const policy = {...l,root:eligibility(l,t),capWei:12n}
  const {publicBid:{statement:s,path,proof}} = proveBid(policy,t,b,seed('tighten'))
  for (const launchCapWei of [12n,11n]) {
    const args = [{...s,launchCapWei},path,proof]
    assert.equal(verifyBid(...args),launchCapWei===12n)
    assert.equal((await contract.call('verifyBid',...args)).value,launchCapWei===12n)
  }
}
