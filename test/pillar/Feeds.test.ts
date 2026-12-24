import { ethers } from "hardhat"
import { expect } from "chai"
import { deploy, e8, id, now, warp } from "./util"

const SPREAD = "CDS.AAPL.5Y.SPREAD", MARK = "CDS.AAPL.5Y.MARK"
const u = (name: string, v: number, status = 0, inputs = 3) => ({ id: id(name), answer: e8(v), status, inputs })

describe("Feeds", () => {
  let reg: any, admin: any, pub: any, conf: any, other: any, spread: any, mark: any
  beforeEach(async () => {
    ;[admin, pub, conf, other] = await ethers.getSigners()
    reg = await deploy("PillarFeedRegistry", [admin.address, "pillar-issuer-1.0"])
    await reg.grantRole(await reg.PUBLISHER_ROLE(), pub.address)
    await reg.grantRole(await reg.CONFIRMER_ROLE(), conf.address)
    await reg.createFeed(SPREAD, 5000, 30)
    await reg.createFeed(MARK, 1000, 30)
    spread = await ethers.getContractAt("PillarFeed", await reg.feedOf(SPREAD))
    mark = await ethers.getContractAt("PillarFeed", await reg.feedOf(MARK))
  })
  const publish = async (...x: any[]) => reg.connect(pub).publish(x, await now())

  it("a contract that only knows Chainlink's interface can read a Pillar feed", async () => {
    await publish(u(SPREAD, 62.5), u(MARK, 98.34))
    const c = await deploy("ChainlinkConsumer")
    const [answer, decimals, updatedAt] = await c.read(spread.address)
    expect(answer).to.equal(e8(62.5)); expect(decimals).to.equal(8)
    expect(updatedAt).to.equal((await spread.latestRoundData())[3])
  })
  it("a batch shares one timestamp and carries status and inputs", async () => {
    await publish(u(SPREAD, 62.5, 1, 0), u(MARK, 98.34, 0, 5))
    const a = await spread.latestDetail(), b = await mark.latestDetail()
    expect(a.updatedAt).to.equal(b.updatedAt)
    expect(a.status).to.equal(1); expect(a.inputs).to.equal(0); expect(b.inputs).to.equal(5)
  })
  it("keeps history by round", async () => {
    await publish(u(SPREAD, 60)); await warp(60); await publish(u(SPREAD, 66))
    expect(await spread.latestRound()).to.equal(2)
    expect(await spread.getAnswer(1)).to.equal(e8(60)); expect((await spread.getRoundData(2))[1]).to.equal(e8(66))
    await expect(spread.getRoundData(0)).to.be.reverted; await expect(spread.getRoundData(3)).to.be.reverted
  })
  it("reverts before the first print instead of returning zero", async () => {
    await expect(spread.latestAnswer()).to.be.reverted; await expect(spread.latestRoundData()).to.be.reverted
  })
  it("only the publisher writes, and nobody writes around the registry", async () => {
    await expect(reg.connect(other).publish([u(SPREAD, 60)], await now())).to.be.reverted
    await expect(spread.connect(admin).post(u(SPREAD, 60), await now(), false, admin.address)).to.be.reverted
    await expect(reg.connect(other).createFeed("X", 1, 1)).to.be.reverted
  })
  it("refuses a zero, negative, future, old, repeated or too-frequent print", async () => {
    await expect(publish(u(SPREAD, 0))).to.be.reverted; await expect(publish(u(SPREAD, -5))).to.be.reverted
    await expect(reg.connect(pub).publish([u(SPREAD, 60)], (await now()) + 1000)).to.be.reverted
    await expect(reg.connect(pub).publish([u(SPREAD, 60)], (await now()) - 301)).to.be.reverted
    const t = await now()
    await reg.connect(pub).publish([u(SPREAD, 60)], t)
    await expect(reg.connect(pub).publish([u(SPREAD, 60)], t)).to.be.reverted
    await expect(publish(u(SPREAD, 60))).to.be.reverted // under 30s later
  })
  it("refuses, rather than clamps, a large move, and refuses the whole batch", async () => {
    await publish(u(SPREAD, 100), u(MARK, 100)); await warp(60)
    await expect(publish(u(SPREAD, 110), u(MARK, 111))).to.be.reverted
    expect(await mark.latestAnswer()).to.equal(e8(100)); expect(await spread.latestAnswer()).to.equal(e8(100))
    await publish(u(SPREAD, 110), u(MARK, 110)) // exactly at the limit is fine
  })
  it("a large move goes live only with a second, different key", async () => {
    await publish(u(MARK, 100)); await warp(60)
    const batch = [u(MARK, 130)]
    await expect(reg.connect(conf).confirmLargeMove(batch)).to.be.revertedWith("not proposed")
    await reg.connect(pub).proposeLargeMove(batch)
    expect(await mark.latestAnswer()).to.equal(e8(100))
    await expect(reg.connect(pub).confirmLargeMove(batch)).to.be.reverted
    await reg.grantRole(await reg.CONFIRMER_ROLE(), pub.address)
    await expect(reg.connect(pub).confirmLargeMove(batch)).to.be.revertedWith("needs a second key")
    await expect(reg.connect(conf).confirmLargeMove([u(MARK, 131)])).to.be.revertedWith("not proposed")
    await reg.connect(conf).confirmLargeMove(batch)
    expect(await mark.latestAnswer()).to.equal(e8(130))
    await expect(reg.connect(conf).confirmLargeMove(batch)).to.be.revertedWith("not proposed") // no replay
  })
  it("a proposal can be rejected", async () => {
    await publish(u(MARK, 100)); await warp(60)
    const batch = [u(MARK, 130)]
    const h = await reg.connect(pub).callStatic.proposeLargeMove(batch)
    await reg.connect(pub).proposeLargeMove(batch); await reg.connect(conf).rejectLargeMove(h)
    await expect(reg.connect(conf).confirmLargeMove(batch)).to.be.revertedWith("not proposed")
  })
  it("rejects duplicate and unknown feeds", async () => {
    await expect(reg.createFeed(MARK, 1, 1)).to.be.revertedWith("feed exists")
    await expect(reg.feedOf("NOPE")).to.be.revertedWith("unknown feed")
    await expect(publish(u("NOPE", 1))).to.be.revertedWith("unknown feed")
  })
})
