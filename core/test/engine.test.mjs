import test from 'node:test'
import assert from 'node:assert/strict'
import {abi, address, bytes, uint, label, hex, keccak, UNIT, CHAIN, canonical, sha256,
  commit, freshSalt, eligibility, tree, verify, allowlist, clear, apportion, buy, sell, fixture, replay,
  viewKey, open, seal, audit, encodePreview, modules, signature, hookAbi} from '../dist/index.js'

const zero = hex(uint(0n))
const {launch:l,bids:b,tickets:t} = fixture('4STOCK')
const [a,c] = b
const partial = (n, launch=l) => clear(launch,t.slice(0,n),b.slice(0,n))
const mini = partial(3)
const key = viewKey()
const envelopes = mini.fills.map(f=>seal(l,f,key))
const receipt = {...mini, revealedCount:3}
const runAudit = (e, r=receipt, k=key) => audit(l,r,t,e,k)
const mutation = v => v.slice(0,-1)+(v.endsWith('0')?'1':'0')

test('Keccak differs from NIST SHA3 and matches Ethereum vectors',()=>{
  assert.equal(label(''),'0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470')
  assert.equal(label('abc'),'0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45')
  assert.equal(label('transfer(address,uint256)').slice(0,10),'0xa9059cbb')
})
test('multi-block Keccak matches a standard 200-byte vector',()=>{
  assert.equal(keccak(Buffer.alloc(200,0xa3)),'0x3a57666b048777f2c953dc4456f45a2588e1cb6f2da760122d530ac2ce607d4a')
})
test('ABI uses seven static words with left padding and exact domain',()=>{
  const words = [56n,l.launchId,a.bidder,a.maxBnbWei,a.maxPriceWei,a.salt,l.epoch]
  const expected = Buffer.from(words.map(v=>BigInt(v).toString(16).padStart(64,'0')).join(''),'hex')
  assert.equal(expected.length,224)
  assert.deepEqual(abi(...words),expected)
  assert.equal(commit(l,a),keccak(expected))
  assert.equal(CHAIN,56n)
  assert.notEqual(freshSalt(),freshSalt())
})
test('uint and hex guards reject truncation and unsafe coercion',()=>{
  for(const v of [-1n,2n**256n,1,2.5]) assert.throws(()=>uint(v))
  assert.equal(uint(2n**256n-1n).length,32)
  assert.throws(()=>address(hex(Buffer.alloc(20))))
  assert.throws(()=>commit(l,{...a,salt:a.bidder}))
  assert.throws(()=>bytes('0xGG',1))
})
test('tampered amount, limit, salt and sender cannot open commitment',()=>{
  for(const patch of [{maxBnbWei:1n},{maxPriceWei:1n},{salt:zero},{bidder:c.bidder}])
    assert.throws(()=>clear(l,t.slice(0,1),[{...a,...patch}]),/commitment|unknown/)
})
test('launch and epoch replay fail even with fresh eligibility proofs',()=>{
  for(const changed of [{...l,launchId:label('next')},{...l,epoch:2n}]){
    const root = eligibility(changed,t[0])
    assert.throws(()=>clear({...changed,root},[{...t[0],proof:[]}],[a]),/commitment/)
    assert.notEqual(commit(changed,a),commit(l,a))
  }
})
test('one ticket per wallet including mixed case and duplicate reveal',()=>{
  const f = t[10]
  assert.throws(()=>clear(l,[f,{...f,bidder:'0x'+f.bidder.slice(2).toUpperCase()}],[]),/duplicate/)
  assert.throws(()=>clear(l,[t[0]],[a,a]),/duplicate/)
  assert.throws(()=>allowlist(l,[t[0],t[0]]),/duplicate/)
})
test('forfeit only fixed bond on missing private reveal',()=>{
  const result=clear(l,t.slice(0,2),[a])
  const missing=result.fills[1]
  assert.equal(result.forfeitedWei,l.bondWei)
  assert.equal(missing.reason,'unrevealed')
  assert.equal(missing.refundWei,c.maxBnbWei)
  assert.equal(missing.bondRefundWei,0n)
  assert.equal(missing.tokenAtoms,0n)
  assert.throws(()=>seal(l,missing,key))
})
test('all unrevealed leaves pool unchanged with no price',()=>{
  const r=clear(l,t,[])
  assert.equal(r.price,null)
  assert.equal(r.settlementRoot,null)
  assert.equal(r.forfeitedWei,51n*l.bondWei)
  assert.deepEqual(r.pool,l.pool)
})
test('invalid Merkle path, transplanted leaf and forged cap fail closed',()=>{
  for(const patch of [{proof:[zero]},{capWei:t[0].capWei+1n},{bidder:c.bidder}])
    assert.throws(()=>clear(l,[{...t[0],...patch}],[]),/eligibility/)
  assert.equal(verify(l.root,eligibility(l,t[0]),['0x12']),false)
})
test('odd binary tree promotes unpaired nodes and ignores input order',()=>{
  const leaves = b.slice(0,7).map(x=>commit(l,x))
  const tr=tree(leaves)
  for(const leaf of leaves) assert.ok(verify(tr.root,leaf,tr.proof(leaf)))
  assert.equal(tree(leaves.reverse()).root,tr.root)
  assert.throws(()=>tree([zero,zero]))
})
test('48 shuffled retail bids give identical allocations, roots and rational price',()=>{
  const base = partial(48)
  for (const step of [5,7,11]) {
    const reorder = rows=>Array.from({length:48},(_,i)=>rows[(i*step+3)%48])
    assert.deepEqual(clear(l,reorder(t),reorder(b).reverse()),base)
  }
})
test('wallet and launch caps apply before redistribution, all excess refunded',()=>{
  const capWei=UNIT/7n
  const result=partial(48,{...l,capWei})
  for(const [i,f] of result.fills.entries()){
    assert.equal(f.amountWei,[capWei,t[i].capWei,b[i].maxBnbWei].reduce((x,y)=>x<y?x:y))
    assert.equal(f.amountWei+f.refundWei,b[i].maxBnbWei)
  }
})
test('underfunded escrow fails before quote',()=>{
  assert.throws(()=>clear(l,[{...t[0],depositWei:1n}],[a]),/escrow/)
})
test('low limit receives complete refund and remaining price is recomputed',()=>{
  const poor={...a,maxPriceWei:1n}
  const result=clear(l,[{...t[0],commitment:commit(l,poor)},t[1]],[poor,c])
  assert.equal(result.fills[0].reason,'limit')
  assert.equal(result.fills[0].refundWei,a.maxBnbWei)
  assert.equal(result.forfeitedWei,0n)
  assert.deepEqual(result.price,clear(l,[t[1]],[c]).price)
})
test('migration truncates pro rata exactly then closes curve',()=>{
  const threshold=UNIT/10n+17n
  const result=partial(48,{...l,pool:{...l.pool,threshold}})
  assert.equal(result.collectedWei,threshold)
  assert.ok(result.migrated)
  assert.throws(()=>buy(result.pool,1n),/migrated/)
  assert.throws(()=>sell(result.pool,1n),/migrated/)
  const weights=partial(48).fills.map(f=>f.amountWei)
  const total=weights.reduce((p,n)=>p+n)
  result.fills.forEach((f,i)=>{
    const err=f.amountWei*total-threshold*weights[i]
    assert.ok(-total<err && err<total)
  })
})
test('Hamilton tie is canonical and ignores input order',()=>{
  const rows=b.slice(0,3).map(r=>({bidder:r.bidder,weight:1n}))
  assert.equal(apportion(1n,rows).get(a.bidder),1n)
  assert.deepEqual(apportion(1n,rows),apportion(1n,rows.reverse()))
})
test('each allocation is within one atom of the single uniform quote',()=>{
  const r=partial(48)
  for(const f of r.fills){
    const diff=f.tokenAtoms*r.collectedWei-f.amountWei*r.tokensOut
    assert.ok(-r.collectedWei<diff && diff<r.collectedWei)
    assert.ok(f.amountWei*UNIT<=f.tokenAtoms*a.maxPriceWei)
  }
})
test('tiny inventory cannot silently take a deposit',()=>{
  const r=partial(2,{...l,pool:{...l.pool,y:1n}})
  assert.equal(r.collectedWei,0n)
  assert.ok(r.fills.every(f=>f.reason==='dust'))
})
test('BigInt buys and sales conserve reserves with bounded rounding',()=>{
  for(let i=1n;i<=100n;i++){
    const amount = UNIT/i + i
    const q=buy(l.pool,amount)
    const s=sell(q.pool,q.tokens)
    assert.equal(s.pool.y,l.pool.y)
    assert.equal(s.pool.x+s.proceeds,l.pool.x+amount)
    assert.ok(s.proceeds<=amount)
    const delta=q.pool.x*q.pool.y-l.pool.x*l.pool.y
    assert.ok(delta>=0n && delta<q.pool.x)
  }
  assert.throws(()=>sell(l.pool,UNIT))
})
test('authorized fixed-size envelope opens and complete audit reconciles',()=>{
  const r=open(l,envelopes[0],key)
  assert.deepEqual(r,{bidder:a.bidder,amountWei:a.maxBnbWei,capOk:true,
    saltHash:keccak(bytes(a.salt,32)),tokenAtoms:mini.fills[0].tokenAtoms})
  assert.equal(bytes(envelopes[0].ciphertext,160).length,160)
  assert.notEqual(seal(l,mini.fills[0],key).iv,envelopes[0].iv)
  assert.equal(runAudit([...envelopes].reverse()),3)
})
test('wrong key, domain, tag, commitment, IV or ciphertext fails authentication',()=>{
  const e=envelopes[0]
  assert.throws(()=>open(l,e,viewKey()))
  assert.throws(()=>open({...l,epoch:2n},e,key))
  for(const field of ['commitment','tag','iv','ciphertext'])
    assert.throws(()=>open(l,{...e,[field]:mutation(e[field])},key))
})
test('auditor rejects omitted, duplicate or inconsistent disclosures',()=>{
  assert.throws(()=>runAudit(envelopes.slice(1)),/missing/)
  assert.throws(()=>runAudit([envelopes[0],envelopes[0],envelopes[2]]),/roster/)
  assert.throws(()=>runAudit(envelopes,{...receipt,settlementRoot:zero}),/mismatch/)
  assert.throws(()=>runAudit(envelopes,{...receipt,collectedWei:0n}),/mismatch/)
})
test('auditor recomputes cap instead of trusting encrypted flag',()=>{
  const forged=seal(l,{...mini.fills[0],capWei:l.capWei,amountWei:l.capWei},key)
  assert.equal(open(l,forged,key).capOk,true)
  assert.throws(()=>runAudit([forged,...envelopes.slice(1)]),/cap violation/)
})
test('six-module static tuple encoder matches independent word layout',()=>{
  const routes=Object.fromEntries(Object.keys(modules).map((k,i)=>[k,hex(uint(BigInt(i+1)).subarray(12))]))
  const batch={launchId:l.launchId,epoch:1n,eligibilityRoot:l.root,settlementRoot:mini.settlementRoot,
    collectedWei:mini.collectedWei,tokensOut:mini.tokensOut,migrate:true}
  const encoded=encodePreview(routes,batch)
  const words=[1n,2n,3n,4n,5n,6n,...Object.values(batch)].map(v=>BigInt(v).toString(16).padStart(64,'0')).join('')
  assert.equal(hookAbi[0].inputs[0].components.length,6)
  assert.equal(encoded.data,label(signature).slice(0,10)+words)
  assert.equal(encoded.routeDigest,keccak(Buffer.from('38'.padStart(64,'0')+words,'hex')))
  assert.throws(()=>encodePreview({...routes,token:hex(Buffer.alloc(20))},batch))
})
test('canonical JSON is key-order independent and preserves large integers',()=>{
  assert.equal(canonical({z:UNIT,a:[1,true]}),'{"a":[1,true],"z":"1000000000000000000"}')
  assert.equal(sha256(canonical({a:1,b:2})),sha256(canonical({b:2,a:1})))
  assert.throws(()=>canonical({bad:1.1}))
})
for(const mode of ['4STOCK','MEME']){
  test(mode+' | front placement hurts retail and yields positive bot earnings',()=>{
    const {publicSequential:p}=replay(mode)
    assert.ok(p.front.exit.netWei>0n)
    assert.ok(p.back.exit.netWei<=0n)
    assert.ok(p.front.retailAtoms<p.back.retailAtoms && p.retailPricePremiumPpm>0n)
    assert.equal(p.frontRunMevWei,p.front.exit.netWei-p.back.exit.netWei)
  })
  test(mode+' | sealed order advantage is zero with full accounting and coverage',()=>{
    const s=replay(mode), q=s.blindBatch
    assert.equal(q.auditedWallets,51)
    assert.equal(q.weiResidual,0n)
    assert.equal(q.tokenResidual,0n)
    assert.equal(q.frontRunMevWei,0n)
    assert.deepEqual(q.frontExit,q.backExit)
    assert.equal(q.orderingAdvantagePpm,0n)
    assert.equal(s.savedWei,s.publicSequential.frontRunMevWei)
  })
}
