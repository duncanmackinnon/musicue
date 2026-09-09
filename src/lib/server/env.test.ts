import { describe, expect, it } from "vitest";

import {
  databaseKind,
  mediaStorageKind,
  providerConfiguration,
} from "@/lib/server/env";

describe("provider configuration", () => {
  it("keeps local development defaults when no deployment provider is configured", () => {
    expect(providerConfiguration({ NODE_ENV: "development" })).toEqual({
      databaseKind: "sqlite",
      mediaStorageKind: "filesystem",
    });
  });

  it("preserves explicitly configured SQLite and filesystem storage outside Vercel", () => {
    const environment = {
      NODE_ENV: "production",
      DATABASE_KIND: "sqlite",
      MEDIA_STORAGE: "filesystem",
    };
    expect(databaseKind(environment)).toBe("sqlite");
    expect(mediaStorageKind(environment)).toBe("filesystem");
  });

  it("requires both provider settings in production", () => {
    expect(() => providerConfiguration({
      NODE_ENV: "production",
      MEDIA_STORAGE: "filesystem",
    })).toThrow(/DATABASE_KIND must be explicitly configured/u);
    expect(() => providerConfiguration({
      NODE_ENV: "production",
      DATABASE_KIND: "sqlite",
    })).toThrow(/MEDIA_STORAGE must be explicitly configured/u);
  });

  it("rejects unsupported provider names instead of selecting local fallbacks", () => {
    expect(() => providerConfiguration({
      NODE_ENV: "development",
      DATABASE_KIND: "sqlite3",
      MEDIA_STORAGE: "filesystem",
    })).toThrow(/Unsupported DATABASE_KIND/u);
    expect(() => providerConfiguration({
      NODE_ENV: "development",
      DATABASE_KIND: "sqlite",
      MEDIA_STORAGE: "filesytem",
    })).toThrow(/Unsupported MEDIA_STORAGE/u);
  });

  it("requires PostgreSQL and Blob whenever the Vercel marker is present", () => {
    expect(() => providerConfiguration({
      NODE_ENV: "development",
      VERCEL: "1",
      DATABASE_KIND: "sqlite",
      MEDIA_STORAGE: "blob",
    })).toThrow(/Vercel requires DATABASE_KIND=postgresql and MEDIA_STORAGE=blob/u);
    expect(() => providerConfiguration({
      NODE_ENV: "production",
      VERCEL: "1",
      DATABASE_KIND: "postgresql",
      MEDIA_STORAGE: "filesystem",
    })).toThrow(/Vercel requires DATABASE_KIND=postgresql and MEDIA_STORAGE=blob/u);
    expect(providerConfiguration({
      NODE_ENV: "production",
      VERCEL: "1",
      DATABASE_KIND: "postgresql",
      MEDIA_STORAGE: "blob",
    })).toEqual({
      databaseKind: "postgresql",
      mediaStorageKind: "blob",
    });
  });
});
