import "server-only";

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { mediaStorageKind } from "@/lib/server/env";

export type StoredObject = {
  body: Uint8Array | ReadableStream<Uint8Array>;
  contentType: string;
  size: number;
};

export interface StorageAdapter {
  get(key: string): Promise<StoredObject | null>;
}

export class FilesystemStorageAdapter implements StorageAdapter {
  private readonly root: string;

  constructor(root = process.env.MEDIA_ROOT ?? "var/media") {
    const normalized = root.replaceAll("\\", "/").replace(/^\.\//u, "");
    if (!normalized || normalized.split("/").includes("..") || path.isAbsolute(normalized)) {
      throw new Error("MEDIA_ROOT must be a project-relative path without parent traversal");
    }
    this.root = `${process.cwd()}${path.sep}${normalized.replaceAll("/", path.sep)}`;
  }

  private resolveKey(key: string): string {
    const parts = key.replaceAll("\\", "/").split("/");
    if (!parts.length || parts.some((part) => !part || part === "." || part === "..")) throw new Error("Invalid media storage key");
    return `${this.root}${path.sep}${parts.join(path.sep)}`;
  }

  async get(key: string): Promise<StoredObject | null> {
    const filePath = this.resolveKey(key);
    try {
      const [body, info] = await Promise.all([readFile(filePath), stat(filePath)]);
      return { body, contentType: "audio/wav", size: info.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
}

export class VercelBlobStorageAdapter implements StorageAdapter {
  async get(key: string): Promise<StoredObject | null> {
    const { get } = await import("@vercel/blob");
    const result = await get(key, {
      access: "private",
      useCache: false,
    });
    if (!result || result.statusCode === 304 || !result.stream) return null;
    return {
      body: result.stream,
      contentType: result.blob.contentType,
      size: result.blob.size,
    };
  }
}

export function mediaStorage(): StorageAdapter {
  return mediaStorageKind() === "blob"
    ? new VercelBlobStorageAdapter()
    : new FilesystemStorageAdapter();
}
