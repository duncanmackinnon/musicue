import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeAdminMutation: vi.fn(),
  isAdminAuthenticated: vi.fn(),
  isAdminRequest: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/admin-auth", () => ({
  authorizeAdminMutation: mocks.authorizeAdminMutation,
  isAdminAuthenticated: mocks.isAdminAuthenticated,
  isAdminRequest: mocks.isAdminRequest,
}));

import {
  playerAccessForRequest,
  playerAccessForServerComponent,
} from "@/lib/server/player-access";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authorizeAdminMutation.mockReturnValue(false);
  mocks.isAdminAuthenticated.mockResolvedValue(false);
  mocks.isAdminRequest.mockReturnValue(false);
});

describe("request-scoped player access", () => {
  it("uses the verified admin cookie for read-only requests", () => {
    const request = {} as Parameters<typeof playerAccessForRequest>[0];
    mocks.isAdminRequest.mockReturnValue(true);

    expect(playerAccessForRequest(request)).toEqual({ operatorAuthenticated: true });
    expect(mocks.isAdminRequest).toHaveBeenCalledWith(request);
    expect(mocks.authorizeAdminMutation).not.toHaveBeenCalled();
  });

  it("requires the admin mutation origin guard for writes", () => {
    const request = {} as Parameters<typeof playerAccessForRequest>[0];
    mocks.isAdminRequest.mockReturnValue(true);

    expect(playerAccessForRequest(request, true)).toEqual({ operatorAuthenticated: false });
    expect(mocks.authorizeAdminMutation).toHaveBeenCalledWith(request);
    expect(mocks.isAdminRequest).not.toHaveBeenCalled();
  });

  it("reads the same verified admin session in a Server Component", async () => {
    mocks.isAdminAuthenticated.mockResolvedValue(true);

    await expect(playerAccessForServerComponent()).resolves.toEqual({
      operatorAuthenticated: true,
    });
  });
});
