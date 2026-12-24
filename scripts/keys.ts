// Makes throwaway testnet keys in .local/keys.json (git ignores it) and prints only their addresses.   npm run keys
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import { Wallet } from "ethers"

const FILE = ".local/keys.json", keys = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {}
for (const k of ["deployer", "publisher", "keeper"]) keys[k] ??= Wallet.createRandom().privateKey
mkdirSync(".local", { recursive: true })
writeFileSync(FILE, JSON.stringify(keys, null, 1) + "\n", { mode: 0o600 })
for (const k in keys) console.log(k.padEnd(10), new Wallet(keys[k]).address)
