import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const { refreshMock, replaceMock } = vi.hoisted(() => ({
  refreshMock: vi.fn(),
  replaceMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock, replace: replaceMock }),
  useSearchParams: () => new URLSearchParams(),
}));

import { AdminLogin } from "./admin-login";

afterEach(() => {
  document.body.replaceChildren();
  refreshMock.mockReset();
  replaceMock.mockReset();
});

describe("AdminLogin", () => {
  it("preserves a password entered before hydration and enables submission", async () => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(<AdminLogin />);
    document.body.append(container);

    const input = container.querySelector<HTMLInputElement>("#admin-password");
    const button = container.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(input).not.toBeNull();
    expect(button).toBeDisabled();

    input!.value = "entered-before-hydration";

    let root: Root | undefined;
    await act(async () => {
      root = hydrateRoot(container, <AdminLogin />);
    });

    expect(container.querySelector("form")).toHaveAttribute("data-hydrated", "true");
    expect(input).toHaveValue("entered-before-hydration");
    expect(button).toBeEnabled();

    await act(async () => root?.unmount());
  });
});
