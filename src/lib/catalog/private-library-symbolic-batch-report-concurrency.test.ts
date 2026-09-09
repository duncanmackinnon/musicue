import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, {
    recursive: true,
    force: true,
  })));
});

describe("durable symbolic recreation batch report directory races", () => {
  it("accepts a concurrent directory creator only after verifying the winning path", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "musicue-batch-report-race-"));
    roots.push(root);
    await mkdir(path.join(root, "var", "private-library"), { recursive: true });

    const moduleUrl = pathToFileURL(path.resolve(
      "src/lib/catalog/private-library-symbolic-batch-report.ts",
    )).href;
    const worker = String.raw`
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import path from "node:path";

      const [projectRoot, moduleUrl] = process.argv.slice(1);
      const target = path.join(
        fs.realpathSync(projectRoot),
        "var",
        "private-library",
        "recreation-runs",
      );
      const originalMkdirSync = fs.mkdirSync;
      let armed = true;
      fs.mkdirSync = (directoryPath, options) => {
        if (armed && path.resolve(String(directoryPath)) === target) {
          armed = false;
          originalMkdirSync(directoryPath, options);
        }
        return originalMkdirSync(directoryPath, options);
      };
      syncBuiltinESMExports();

      const { createSymbolicBatchRunReporter } = await import(moduleUrl);
      const reporter = createSymbolicBatchRunReporter({
        projectRoot,
        arguments: {
          help: false,
          all: true,
          videoIds: [],
          reportRoot: "var/private-library/recreation-runs",
          recreation: {},
        },
        runId: "concurrent-winner",
        now: () => new Date("2026-09-08T20:00:00.000Z"),
      });
      reporter.complete({
        selected: 0,
        processed: 0,
        pending: 0,
        interrupted: false,
        counts: { HYBRID: 0, SMALL_FALLBACK: 0, FAILED: 0 },
        items: [],
      });
      if (armed) throw new Error("The concurrent-winner interleaving was not exercised.");
      process.stdout.write(reporter.runDirectory);
    `;

    const { stdout } = await execFileAsync(process.execPath, [
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      worker,
      root,
      moduleUrl,
    ], {
      cwd: process.cwd(),
      windowsHide: true,
    });

    expect(JSON.parse(await readFile(
      path.join(stdout, "started.json"),
      "utf8",
    ))).toMatchObject({ runId: "concurrent-winner" });
  });
});
