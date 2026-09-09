import type { NextRequest } from "next/server";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { mediaStorageKind } from "@/lib/server/env";
import { noStoreJson } from "@/lib/server/http";
import { parseAdminUploadGrant } from "@/lib/server/upload-grants";

export const runtime = "nodejs";
export async function PUT(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const { token } = await params;
  if (request.headers.get("authorization") !== `Bearer ${token}`) {
    return noStoreJson({ error: { code: "FORBIDDEN", message: "Upload authorization is missing" } }, { status: 403 });
  }
  const payload = parseAdminUploadGrant(token);
  if (!payload) {
    return noStoreJson({ error: { code: "FORBIDDEN", message: "Upload authorization is invalid or expired" } }, { status: 403 });
  }
  if (mediaStorageKind() === "blob") {
    return noStoreJson({ error: { code: "BAD_REQUEST", message: "Blob uploads must use the client upload endpoint" } }, { status: 409 });
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length || bytes.length > payload.maxBytes) {
    return noStoreJson({ error: { code: "BAD_REQUEST", message: "Uploaded file size does not match the grant" } }, { status: 422 });
  }
  const configuredRoot = (process.env.MEDIA_ROOT ?? "var/media").replaceAll("\\", "/").replace(/^\.\//u, "");
  if (!configuredRoot || configuredRoot.split("/").includes("..") || path.isAbsolute(configuredRoot)) throw new Error("Invalid MEDIA_ROOT");
  const keyParts = payload.key.replaceAll("\\", "/").split("/");
  if (keyParts.some((part) => !part || part === "." || part === "..")) throw new Error("Invalid upload key");
  const root = `${process.cwd()}${path.sep}${configuredRoot.replaceAll("/", path.sep)}`;
  const filePath = `${root}${path.sep}${keyParts.join(path.sep)}`;
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, bytes);
  return noStoreJson({ key: payload.key, pathname: payload.key });
}
