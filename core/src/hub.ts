import { abi, address, bytes, CHAIN, check, hex, keccak, label, type Hex } from './abi.js'

export const modules = {
  token: 'Token • deliver allocated token atoms',
  vault: 'Vault • reconcile escrow, refunds and forfeits',
  curve: 'Curve • quote one aggregate constant-product buy',
  trade: 'Trade • accept a single batch receipt',
  migration: 'Migration • signal threshold crossing',
  customData: 'CustomData • bind eligibility and settlement roots'
} as const
export type Routes = Record<keyof typeof modules,Hex>
export interface Batch {
  launchId: Hex; epoch: bigint; eligibilityRoot: Hex; settlementRoot: Hex
  collectedWei: bigint; tokensOut: bigint; migrate: boolean
}
const moduleFields = (Object.keys(modules) as (keyof Routes)[]).map(name => ({name,type:'address' as const}))
const batchFields = [
  {name:'launchId',type:'bytes32'},{name:'epoch',type:'uint256'},
  {name:'eligibilityRoot',type:'bytes32'},{name:'settlementRoot',type:'bytes32'},
  {name:'collectedWei',type:'uint256'},{name:'tokensOut',type:'uint256'},
  {name:'migrate',type:'bool'}
] as const
export const hookAbi = [{
  name:'preview', type:'function',stateMutability:'pure',
  inputs:[{name:'m',type:'tuple',components:moduleFields},{name:'b',type:'tuple',components:batchFields}],
  outputs:[{name:'routeDigest',type:'bytes32'}]
}] as const
export const signature = 'preview((address,address,address,address,address,address),(bytes32,uint256,bytes32,bytes32,uint256,uint256,bool))'
// Same static tuple layout as viem encodeFunctionData({abi:hookAbi,functionName:'preview',args:[m,b]}).
export function encodePreview(m: Routes,b: Batch) {
  for (const hash of [b.launchId,b.eligibilityRoot,b.settlementRoot]) bytes(hash,32)
  check(b.collectedWei > 0n && b.tokensOut > 0n && typeof b.migrate === 'boolean', 'empty or invalid batch')
  const payload = abi(...moduleFields.map(f => address(m[f.name])), b.launchId,b.epoch,
    b.eligibilityRoot,b.settlementRoot,b.collectedWei,b.tokensOut,b.migrate ? 1n : 0n)
  return {chainId:CHAIN, data:hex(Buffer.concat([bytes(label(signature),32).subarray(0,4),payload])),
    routeDigest:keccak(Buffer.concat([abi(CHAIN),payload]))}
}
