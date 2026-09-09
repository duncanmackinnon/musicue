import { randomBytes, scryptSync } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";

const fromStandardInput = process.argv.includes("--stdin");
const password = fromStandardInput
  ? readFileSync(0, "utf8").replace(/\r?\n$/u, "")
  : process.argv[2];

if (!password || password.length < 12) {
  console.error(
    "Usage: pnpm admin:hash -- \"a password of at least 12 characters\"\n"
      + "   or: send one password line to pnpm admin:hash -- --stdin",
  );
  process.exit(1);
}

const salt = randomBytes(16);
const digest = scryptSync(password, salt, 64);

process.stdout.write(
  `scrypt:${salt.toString("base64url")}:${digest.toString("base64url")}\n`,
);
