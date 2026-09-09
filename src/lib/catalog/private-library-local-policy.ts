export type PrivateLibraryLocalEnvironment = Record<string, string | undefined>;

function appUrlIsLoopback(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const hostname = url.hostname.toLocaleLowerCase().replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
    if (hostname === "localhost" || hostname === "::1") return true;
    const octets = hostname.split(".");
    return octets.length === 4
      && octets[0] === "127"
      && octets.every((part) => /^\d{1,3}$/u.test(part) && Number(part) <= 255);
  } catch {
    return false;
  }
}

/** The shared fail-closed boundary for operator-supplied local content. */
export function privateLibraryLocalEnvironmentEnabled(
  environment: PrivateLibraryLocalEnvironment,
): boolean {
  return environment.DATABASE_KIND === "sqlite"
    && environment.MEDIA_STORAGE === "filesystem"
    && environment.VERCEL === undefined
    && environment.NODE_ENV !== "production"
    && appUrlIsLoopback(environment.NEXT_PUBLIC_APP_URL);
}

/**
 * Allows the owner of an operator-supplied local library to waive only its
 * discovery-popularity floor. Public publication policy is not coupled to
 * this flag and remains unchanged.
 */
export function privateLibraryIgnoreViewThresholdsEnabled(
  environment: PrivateLibraryLocalEnvironment,
): boolean {
  return environment.PRIVATE_LIBRARY_IGNORE_VIEW_THRESHOLDS === "true"
    && environment.PRIVATE_LIBRARY_MODE === "true"
    && privateLibraryLocalEnvironmentEnabled(environment);
}
