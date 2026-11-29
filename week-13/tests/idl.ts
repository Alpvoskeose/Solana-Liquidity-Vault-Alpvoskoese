import { readFileSync } from "fs";
import { resolve } from "path";
import { assert } from "chai";
import idl from "../idl/liquidity_vault.json";
import config from "../devnet-vault.json";

describe("Week 13 versioned IDL", () => {
  it("matches the complete generated Anchor interface and configured Program ID", () => {
    const generated = JSON.parse(readFileSync(resolve(__dirname, "../target/idl/liquidity_vault.json"), "utf8"));
    assert.deepEqual(idl, generated);
    assert.equal(idl.address, config.programId);
    assert.equal(idl.metadata.version, "0.1.0");
  });
});
