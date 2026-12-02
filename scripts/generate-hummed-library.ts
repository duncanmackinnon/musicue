import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { HUMMING_ROOT, HUMMING_TOOL, prepareHummingJobs } from "../src/lib/catalog/private-library-humming";

const videoId = process.argv[2];
if (videoId && !/^[A-Za-z0-9_-]{11}$/u.test(videoId)) throw new Error("Pass one exact video ID or no arguments for the verified library.");
const jobs = await prepareHummingJobs(process.cwd(), videoId);
const output = path.resolve(HUMMING_ROOT);
await mkdir(output, { recursive: true });
const jobPath = path.join(output, "jobs.json");
await writeFile(jobPath, JSON.stringify(jobs, null, 2));
console.log(`Preparing ${jobs.length} reconstructed arrangements with synthesized humming.`);
const python = process.env.MUSICUE_HUMMING_PYTHON ?? "tools/symbolic-recreation/.venv-basic-pitch/Scripts/python.exe";
const child = spawn(python, [HUMMING_TOOL, "--jobs", jobPath, "--output", output], { stdio: "inherit" });
child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
