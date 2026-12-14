import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { PRIZE_INDEX_COLUMNS } from "@/application/roads/prize-index";
import { prizeIndexFromEnv } from "@/server/roads/prize-index";

describe("prize index file on the server", () => {
  it("picks up an index copied in after the server started, within a minute", () => {
    const path = join(mkdtempSync(join(tmpdir(), "prize-index-")), "prize-index-v1.tsv");
    const env = { OGV_PRIZE_INDEX_PATH: path };
    let clock = 1_000_000;
    const now = () => clock;
    expect(prizeIndexFromEnv(env, now).availability()).toMatchObject({ available: false, reason: "missing" });
    writeFileSync(path, `${PRIZE_INDEX_COLUMNS.join("\t")}\n4026\t-6193\t2791\t519\t0\t145\t0\t1662\t1662\t\t\t\t\t\t\t\t\t\n`);
    clock += 30_000;
    expect(prizeIndexFromEnv(env, now).availability().available).toBe(false);
    clock += 30_000;
    const loaded = prizeIndexFromEnv(env, now);
    expect(loaded.availability()).toMatchObject({ available: true, cellCount: 1 });
    // A loaded index is kept: no re-read on later plans.
    clock += 600_000;
    expect(prizeIndexFromEnv(env, now)).toBe(loaded);
  });
});
