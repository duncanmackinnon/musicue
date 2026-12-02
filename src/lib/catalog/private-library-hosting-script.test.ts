import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  loadExplicitHostedPrivateEnvironment,
  parseHostedPrivateCliArguments,
  prepareHostedPrivateApplyEnvironment,
} from "../../../scripts/host-private-library";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

describe("hosted private CLI", () => {
  it("does not let Node preload the explicit profile before the allowlist loader", async () => {
    const packageJson = JSON.parse(await readFile(path.resolve("package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    const command = packageJson.scripts["library:host"];
    expect(command).not.toContain("--env-file-if-exists");
    expect(command).not.toMatch(/(?:^|\s)--env-file(?:=|\s)/u);
    expect(command).toMatch(/scripts\/host-private-library\.ts --$/u);
  });

  it("defaults to a read-only plan and requires an explicit environment file", () => {
    expect(parseHostedPrivateCliArguments([
      "--env-file",
      ".env.production-import.local",
      "--limit",
      "4",
      "--video-id",
      "0J2QdDbelmY",
    ])).toEqual({
      help: false,
      mode: "plan",
      environmentFile: ".env.production-import.local",
      limit: 4,
      videoId: "0J2QdDbelmY",
    });
    expect(parseHostedPrivateCliArguments([
      "apply",
      "--env-file",
      ".env.production-import.local",
    ]).mode).toBe("apply");
    expect(() => parseHostedPrivateCliArguments(["plan"]))
      .toThrow("explicit --env-file");
  });

  it("rejects ambiguous or malformed selection arguments", () => {
    expect(() => parseHostedPrivateCliArguments(["--audio", "separated", "--env-file", "profile.env"]))
      .toThrow("--audio humming");
    expect(parseHostedPrivateCliArguments(["--audio", "humming", "--env-file", "profile.env"]).audio)
      .toBe("humming");
    expect(() => parseHostedPrivateCliArguments([
      "plan",
      "apply",
      "--env-file",
      "profile.env",
    ])).toThrow("exactly one mode");
    expect(() => parseHostedPrivateCliArguments([
      "--env-file",
      "profile.env",
      "--limit",
      "0",
    ])).toThrow("1 through 500");
    expect(() => parseHostedPrivateCliArguments([
      "--env-file",
      "profile.env",
      "--video-id",
      "too-short",
    ])).toThrow("11-character");
  });

  it("clears inherited provider credentials before loading the complete profile", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "musicue-host-env-"));
    temporaryDirectories.push(directory);
    const environmentFile = path.join(directory, "host.env");
    await writeFile(environmentFile, [
      "NODE_ENV=production",
      "BLOB_READ_WRITE_TOKEN=blob-token",
      "VERCEL_OIDC_TOKEN=pulled-oidc",
      "BLOB_STORE_ID=pulled-store",
      "UNRELATED_PROFILE_SECRET=must-not-load",
    ].join("\n"), "utf8");
    const environment: Record<string, string | undefined> = {
      NODE_ENV: "development",
      DATABASE_URL: "sqlite:stale.db",
      VERCEL_OIDC_TOKEN: "stale-oidc",
      BLOB_STORE_ID: "stale-store",
      PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE: "true",
      YOUTUBE_API_KEY: "AIzaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      UNRELATED: "preserved",
    };

    await loadExplicitHostedPrivateEnvironment(environmentFile, environment);

    expect(environment).toMatchObject({
      NODE_ENV: "production",
      YOUTUBE_API_KEY: "AIzaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      BLOB_READ_WRITE_TOKEN: "blob-token",
      UNRELATED: "preserved",
    });
    expect(environment.DATABASE_URL).toBeUndefined();
    expect(environment.VERCEL_OIDC_TOKEN).toBeUndefined();
    expect(environment.BLOB_STORE_ID).toBeUndefined();
    expect(environment.PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE).toBeUndefined();
  });

  it("selects the static Blob method and derives only operation-owned apply flags", () => {
    const environment: Record<string, string | undefined> = {
      BLOB_READ_WRITE_TOKEN: "static-token",
      VERCEL_OIDC_TOKEN: "pulled-oidc",
      BLOB_STORE_ID: "pulled-store",
    };
    prepareHostedPrivateApplyEnvironment(environment);
    expect(environment).toMatchObject({
      NODE_ENV: "production",
      PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE: "true",
      BLOB_READ_WRITE_TOKEN: "static-token",
    });
    expect(environment.VERCEL_OIDC_TOKEN).toBeUndefined();
    expect(environment.BLOB_STORE_ID).toBeUndefined();
  });
});
