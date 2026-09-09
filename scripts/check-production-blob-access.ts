import { list } from "@vercel/blob";

async function main(): Promise<void> {
  // Workstation release jobs use the short-lived environment supplied by
  // `vercel env run`. Prefer the explicitly provisioned read/write token there
  // instead of a local-development OIDC assertion that cannot address the
  // production-only store.
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    delete process.env.VERCEL_OIDC_TOKEN;
    delete process.env.BLOB_STORE_ID;
  }
  const result = await list({ limit: 1, prefix: "private/musicue-hosted-v1/" });
  process.stdout.write(
    `Production Blob access OK (${result.blobs.length} matching object${result.blobs.length === 1 ? "" : "s"} sampled).\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
