import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import solc from 'solc'
import { createEVM } from '@ethereumjs/evm'
import { createCustomCommon, Mainnet, Hardfork } from '@ethereumjs/common'
import { hexToBytes, bytesToHex } from '@ethereumjs/util'
import { encodeFunctionData, decodeFunctionResult, toFunctionSelector } from 'viem'
import { sha256 } from '../dist/index.js'

export const PINNED_V1_CLEARING_SHA256 =
  '6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9'
export const PINNED_V2_EVM_ZK_SHA256 =
  '007a3d807d0a84960d151ebd14590ce83885e694c86ad14756e55f76b2a71b58'

const GAS_LIMIT = 30_000_000n

export async function compileV3Contracts(contractFiles = ['BlindCurveAdmissionV3.sol']) {
  const sources = Object.fromEntries(
    contractFiles.map((file) => {
      const content = readFileSync(new URL('../contracts/' + file, import.meta.url), 'utf8').replaceAll(
        '\r\n',
        '\n'
      )
      return [file, { content }]
    })
  )
  const settings = {
    evmVersion: 'cancun',
    optimizer: { enabled: true, runs: 200 },
    outputSelection: {
      '*': {
        '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'],
      },
    },
  }
  const output = JSON.parse(
    solc.compile(JSON.stringify({ language: 'Solidity', sources, settings }))
  )
  assert.deepEqual(output.errors ?? [], [], 'solc v3 diagnostics: ' + JSON.stringify(output.errors))

  const common = createCustomCommon({ chainId: 56 }, Mainnet, { hardfork: Hardfork.Cancun })
  const evm = await createEVM({ common })
  const artifacts = {}
  const contracts = {}

  for (const file of contractFiles) {
    const name = file.replace(/\.sol$/, '')
    const { abi, evm: compiled } = output.contracts[file][name]
    const init = Buffer.from(compiled.bytecode.object, 'hex')
    const code = Buffer.from(compiled.deployedBytecode.object, 'hex')
    assert.ok(code.length > 0 && code.length <= 24576, `${name} runtime size invalid: ${code.length}`)
    const creation = await evm.runCode({ code: init, gasLimit: GAS_LIMIT })
    assert.ifError(creation.exceptionError)
    assert.equal(
      bytesToHex(creation.returnValue),
      bytesToHex(code),
      `${name} creation output differs from deployedBytecode`
    )

    artifacts[name] = {
      initSha256: sha256(init),
      runtimeSha256: sha256(code),
      initBytes: init.length,
      runtimeBytes: code.length,
      runtimeBytecode: '0x' + code.toString('hex'),
      abi,
    }

    async function raw(input) {
      const data = hexToBytes(input)
      evm.journal.cleanJournal()
      for (const n of [6, 7]) evm.journal.addAlwaysWarmAddress(n.toString().padStart(40, '0'))
      const result = await evm.runCode({
        code: creation.returnValue,
        data,
        gasLimit: GAS_LIMIT,
        isStatic: true,
      })
      return {
        error: result.exceptionError?.error,
        raw: bytesToHex(result.returnValue),
        gas: Number(result.executionGasUsed),
      }
    }

    function encode(functionName, ...args) {
      return encodeFunctionData({ abi, functionName, args })
    }

    async function call(functionName, ...args) {
      const input = encode(functionName, ...args)
      const result = await raw(input)
      assert.equal(result.error, undefined, `${name}.${functionName} failed: ${result.error} ${result.raw}`)
      const value = decodeFunctionResult({ abi, functionName, data: result.raw })
      return { ...result, value, input }
    }

    async function revert(functionName, ...args) {
      const result = await raw(encode(functionName, ...args))
      assert.equal(result.error, 'revert', `${name}.${functionName} should revert`)
      return result
    }

    contracts[name] = { abi, raw, encode, call, revert, artifact: artifacts[name] }
  }

  return {
    contracts,
    artifacts,
    compiler: {
      version: solc.version(),
      evmVersion: settings.evmVersion,
      optimizer: settings.optimizer,
      diagnostics: 0,
    },
  }
}

export async function buildAdmissionV3Artifact({ write = true } = {}) {
  const { artifacts, compiler } = await compileV3Contracts(['BlindCurveAdmissionV3.sol'])
  const admission = artifacts.BlindCurveAdmissionV3
  const verifyBidFn = admission.abi.find((item) => item.type === 'function' && item.name === 'verifyBid')
  assert.ok(verifyBidFn, 'verifyBid ABI item missing')
  const verifyBidSelector = toFunctionSelector(verifyBidFn)

  const payload = {
    version: 'BlindCurve/AdmissionV3/1',
    contract: 'BlindCurveAdmissionV3',
    chainId: '56',
    synthetic: true,
    parentSha256: {
      clearingProof: PINNED_V1_CLEARING_SHA256,
      evmZkProof: PINNED_V2_EVM_ZK_SHA256,
    },
    compiler,
    execution: 'EthereumJS Cancun runtime gas only, chain ID 56, warm ECADD/ECMUL, no RPC',
    verifyBidSelector,
    initSha256: admission.initSha256,
    runtimeSha256: admission.runtimeSha256,
    initBytes: admission.initBytes,
    runtimeBytes: admission.runtimeBytes,
    runtimeBytecode: admission.runtimeBytecode,
    abi: admission.abi,
  }
  const serialized = JSON.stringify(payload, null, 2) + '\n'
  const outUrl = new URL('../exports/admission_v3.json', import.meta.url)
  if (write) {
    writeFileSync(outUrl, serialized, 'utf8')
  }
  return { payload, serialized, sha256: sha256(serialized) }
}

if (import.meta.main) {
  const checkOnly = process.argv.includes('--check')
  const res = await buildAdmissionV3Artifact({ write: !checkOnly })
  if (checkOnly) {
    const existing = readFileSync(new URL('../exports/admission_v3.json', import.meta.url), 'utf8')
    assert.equal(sha256(existing), res.sha256, 'admission_v3.json drift detected')
    console.log('verified admission_v3.json SHA-256', res.sha256)
  } else {
    console.log('wrote core/exports/admission_v3.json SHA-256', res.sha256)
    console.log('runtimeSha256', res.payload.runtimeSha256, 'runtimeBytes', res.payload.runtimeBytes)
    console.log('verifyBidSelector', res.payload.verifyBidSelector)
  }
}
