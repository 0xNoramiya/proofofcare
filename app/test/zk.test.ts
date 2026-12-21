import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toHex } from "../src/webauthn.ts";
import { batchChallenge, journal, leaf, nullifier, path, rootOf, tree } from "../src/zk.ts";

const fill = (n: number, v: number) => new Uint8Array(n).fill(v);

describe("privacy mode batch statement", () => {
  // The same vectors as zk/core/src/test.rs and contracts/care_batch/src/test.rs.
  it("matches the Rust vectors", () => {
    const contract = new Uint8Array([1, 2, 3]);
    const kader = new Uint8Array([4, 5]);
    const j = journal({
      contract,
      kader,
      cardRoot: fill(32, 6),
      rpIdHash: fill(32, 7),
      day: 20_000n,
      beacon: fill(32, 8),
      nullifiers: [fill(32, 9), fill(32, 10)],
    });
    expect(createHash("sha256").update(j).digest("hex")).toBe(
      "755c2ed65fbd2f850a7c1beb94aef3b04fad17e4a434dfbb61f5503c4d5b16fc",
    );
    expect(toHex(batchChallenge(contract, kader, 20_000n, fill(32, 8), fill(16, 11)))).toBe(
      "f89796e96cccf2f02aafc075ed77ba8126748ade32760c4c31abb8168f86c9e2",
    );
    expect(toHex(nullifier(contract, fill(32, 12), 20_000n))).toBe(
      "4f198120624577cb9578afc398369de0199158a1a208698972f7ed48cfc8e5a9",
    );
    expect(toHex(leaf(fill(65, 4), fill(32, 12)))).toBe(
      "43e66f6d1a0d2c15f9b4688b2784259c02bfa6b631c74dd7b8e61bef721617a8",
    );
  });

  it("builds a padded tree whose paths lead to the root", () => {
    const leaves = [0, 1, 2, 3, 4].map((i) => fill(32, i));
    const levels = tree(leaves);
    expect(levels[0]?.length).toBe(8);
    expect(levels[levels.length - 1]?.length).toBe(1);
    const root = rootOf(levels);
    leaves.forEach((l, i) => {
      let acc: Uint8Array = l;
      let idx = i;
      for (const sibling of path(levels, i)) {
        acc = idx % 2 === 0 ? sha(1, acc, sibling) : sha(1, sibling, acc);
        idx >>= 1;
      }
      expect(toHex(acc)).toBe(toHex(root));
    });
  });
});

function sha(tag: number, a: Uint8Array, b: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(new Uint8Array([tag])).update(a).update(b).digest());
}
