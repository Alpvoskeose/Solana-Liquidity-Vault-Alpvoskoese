import { createHash } from "crypto";
import { writeFileSync } from "fs";
import { join } from "path";
import { METADATA_PROGRAM_ID } from "@raydium-io/raydium-sdk-v2";
import { PublicKey } from "@solana/web3.js";
import { DEVNET_GENESIS_HASH, DEVNET_RPC_INTERVAL_MS, devnetConnection, readConfig } from "../../scripts/common";

async function main(): Promise<void> {
  const [directory, payerAddress] = process.argv.slice(2);
  const payer = new PublicKey(payerAddress);
  const config = readConfig();
  const rpc = devnetConnection(process.env.SOLANA_RPC_URL ?? config.rpcUrl, DEVNET_RPC_INTERVAL_MS);
  if (await rpc.getGenesisHash() !== DEVNET_GENESIS_HASH) throw new Error("Expected Devnet fixture source.");

  const { programId, pool, ammConfig, poolVault0, poolVault1, observationState, tickArrayBitmapExtension } =
    config.raydium;
  const { tickArrayLower, tickArrayUpper } = config.positions![0];
  const mints = [config.tokens.primary.mint, config.tokens.secondary.mint];
  const programs = [programId, METADATA_PROGRAM_ID.toBase58()];
  const addresses = [
    pool, ammConfig, poolVault0, poolVault1, observationState, tickArrayLower, tickArrayUpper,
    ...mints, tickArrayBitmapExtension, ...programs,
  ];
  const [snapshot, loader] = [
    await rpc.getMultipleAccountsInfoAndContext(addresses.map((key) => new PublicKey(key)), "finalized"),
    new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"),
  ];
  const programData = new Map<string, PublicKey>();
  for (const [index, address] of addresses.entries()) {
    const account = snapshot.value[index];
    if (!account) throw new Error(`Missing fixture account ${address}`);
    if (programs.includes(address)) {
      if (!account.executable || !account.owner.equals(loader) || account.data.readUInt32LE() !== 2) {
        throw new Error(`Expected upgradeable executable ${address}`);
      }
      programData.set(address, new PublicKey(account.data.subarray(4, 36)));
      continue;
    }
    if (mints.includes(address)) {
      // Local test funding only. Replace the two copied mints' authority with the ephemeral payer.
      if (account.data.length !== 82) throw new Error("Expected a legacy SPL mint.");
      account.data.writeUInt32LE(1);
      payer.toBuffer().copy(account.data, 4);
    }
    writeFileSync(join(directory, "accounts", `${address}.json`), JSON.stringify({
      pubkey: address,
      account: {
        lamports: account.lamports, executable: account.executable, owner: account.owner.toBase58(),
        // The RPC rent-epoch sentinel exceeds the JS safe-integer range. These copies are rent exempt.
        rentEpoch: 0, data: [account.data.toString("base64"), "base64"],
      },
    }));
  }

  const binaries = await rpc.getMultipleAccountsInfoAndContext([...programData.values()], {
    commitment: "finalized",
    minContextSlot: snapshot.context.slot,
  });
  for (const [index, address] of [...programData.keys()].entries()) {
    const account = binaries.value[index];
    if (!account?.owner.equals(loader) || account.data.readUInt32LE() !== 3) {
      throw new Error(`Invalid ProgramData for ${address}`);
    }
    const elf = account.data.subarray(45);
    if (elf.subarray(0, 4).toString("hex") !== "7f454c46") throw new Error("Expected an ELF binary.");
    writeFileSync(join(directory, `${address}.so`), elf);
    console.log(`${address} SHA256 ${createHash("sha256").update(elf).digest("hex")}`);
  }
  console.log(`Devnet fixture accounts slot ${snapshot.context.slot}, ProgramData slot ${binaries.context.slot}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
