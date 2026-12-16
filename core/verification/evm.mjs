import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import solc from 'solc'
import { createEVM } from '@ethereumjs/evm'
import { createCustomCommon, Mainnet, Hardfork } from '@ethereumjs/common'
import { hexToBytes, bytesToHex } from '@ethereumjs/util'
import { encodeFunctionData, decodeFunctionResult } from 'viem'
import { sha256 } from '../dist/index.js'

const names = ['BlindCurveHook','BlindCurveSettlementVerifier','BlindCurveBidProof']
const gasLimit = 30_000_000n
export async function compileAndRun() {
  const sources = Object.fromEntries(names.map(name => {
    const file = name + '.sol'
    const content = readFileSync(new URL('../contracts/'+file,import.meta.url),'utf8').replaceAll('\r\n','\n')
    return [file,{content}]
  }))
  const settings = {evmVersion:'cancun',optimizer:{enabled:true,runs:200},
    outputSelection:{'*':{'*':['abi','evm.bytecode.object','evm.deployedBytecode.object']}}}
  const output = JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources,settings})))
  assert.deepEqual(output.errors ?? [],[], 'solc diagnostics: '+JSON.stringify(output.errors))
  const common = createCustomCommon({chainId:56},Mainnet,{hardfork:Hardfork.Cancun})
  const evm = await createEVM({common})
  const artifacts = {}, contracts = {}
  for (const name of names) {
    const {abi,evm:compiled} = output.contracts[name+'.sol'][name]
    const init = Buffer.from(compiled.bytecode.object,'hex')
    const code = Buffer.from(compiled.deployedBytecode.object,'hex')
    assert.ok(code.length > 0 && code.length <= 24576)
    const creation = await evm.runCode({code:init,gasLimit})
    assert.ifError(creation.exceptionError)
    assert.equal(bytesToHex(creation.returnValue),bytesToHex(code))
    artifacts[name] = {initSha256:sha256(init),runtimeSha256:sha256(code),runtimeBytes:code.length}
    async function raw(input) {
      const data = hexToBytes(input)
      evm.journal.cleanJournal()
      for (const n of [6,7]) evm.journal.addAlwaysWarmAddress(n.toString().padStart(40,'0'))
      const result = await evm.runCode({code:creation.returnValue,data,gasLimit,isStatic:true})
      return {error:result.exceptionError?.error,raw:bytesToHex(result.returnValue),
        gas:Number(result.executionGasUsed)}
    }
    function encode(functionName,...args) {
      return encodeFunctionData({abi,functionName,args})
    }
    async function call(functionName,...args) {
      const input = encode(functionName,...args)
      const result = await raw(input)
      assert.equal(result.error,undefined,functionName+' failed: '+result.error+' '+result.raw)
      const value = decodeFunctionResult({abi,functionName,data:result.raw})
      return {...result,value,input}
    }
    async function revert(functionName,...args) {
      const result = await raw(encode(functionName,...args))
      assert.equal(result.error,'revert',functionName+' should revert')
    }
    contracts[name] = {abi,raw,encode,call,revert}
  }
  return {contracts,compiler:{version:solc.version(),evmVersion:settings.evmVersion,
    optimizer:settings.optimizer,diagnostics:0,artifacts}}
}
