import type { NextRequest } from "next/server";
import { issueSignedToken } from "@vercel/blob";
import {
  handleUploadPresigned,
  type HandleUploadPresignedBody,
} from "@vercel/blob/client";
import { authorizeAdminMutation } from "@/lib/server/admin-auth";
import { mediaStorageKind } from "@/lib/server/env";
import { apiError, readJson } from "@/lib/server/http";
import { parseAdminUploadGrant } from "@/lib/server/upload-grants";

export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  if (mediaStorageKind() !== "blob") {
    return apiError(409, "BAD_REQUEST", "Client Blob uploads are not enabled in this environment");
  }
  const body = await readJson(request) as HandleUploadPresignedBody;
  try {
    const result = await handleUploadPresigned({
      request,
      body,
      webhookPublicKey: process.env.BLOB_WEBHOOK_PUBLIC_KEY,
      getSignedToken: async (pathname, clientPayload) => {
        if (!authorizeAdminMutation(request)) throw new Error("Administrator authorization is required");
        const payload = clientPayload ? parseAdminUploadGrant(clientPayload) : null;
        if (!payload) {
          throw new Error("Upload binding is invalid or expired");
        }
        if (pathname !== payload.key) {
          throw new Error("Upload pathname is not authorized");
        }
        const allowedContentTypes = payload.kind === "admin-stem-upload"
          ? ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"]
          : [payload.contentType];
        const validUntil = payload.exp * 1000;
        return {
          token: await issueSignedToken({
            pathname,
            operations: ["put"],
            allowedContentTypes,
            maximumSizeInBytes: payload.maxBytes,
            validUntil,
          }),
          urlOptions: {
            allowedContentTypes,
            maximumSizeInBytes: payload.maxBytes,
            validUntil,
            addRandomSuffix: false,
            allowOverwrite: false,
            tokenPayload: clientPayload,
          },
        };
      },
      onUploadCompleted: async () => {
        // The arrangement attach endpoint validates the private pathname and
        // inspects the WAV before creating a media record.
      },
    });
    return Response.json(result);
  } catch (error) {
    return apiError(400, "BAD_REQUEST", error instanceof Error ? error.message : "Blob upload could not be authorized");
  }
}
