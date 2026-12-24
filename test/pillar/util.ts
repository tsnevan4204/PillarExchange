import { ethers, network } from "hardhat"
import { BigNumber } from "ethers"

export const id = (s: string) => ethers.utils.id(s)
export const e8 = (n: number | string) => ethers.utils.parseUnits(Number(n).toFixed(8), 8)
export const e18 = (n: number | string) => ethers.utils.parseEther(String(n))
export const usd = (n: number | string) => ethers.utils.parseUnits(String(n), 6)
export const num = (b: BigNumber, d = 18) => Number(ethers.utils.formatUnits(b, d))
export const deploy = async (name: string, args: any[] = [], libraries: any = {}): Promise<any> =>
  (await ethers.getContractFactory(name, { libraries })).deploy(...args)
export const now = async () => (await ethers.provider.getBlock("latest")).timestamp
export async function warp(seconds: number) {
  await network.provider.send("evm_increaseTime", [seconds])
  await network.provider.send("evm_mine")
}
/** Run `fn` against a chain state that is rolled back afterwards. */
export async function snapshot() {
  const s = await network.provider.send("evm_snapshot")
  return async () => { await network.provider.send("evm_revert", [s]) }
}
