import { createBrowserBbSdk } from "@bb/sdk/browser";
import { fetchWithAppSurface } from "./app-surface";
import { directLinkBaseUrl } from "./direct-link-base-url";

const BASE_URL =
  typeof window === "undefined"
    ? "http://localhost"
    : (directLinkBaseUrl() ?? window.location.origin);

export const sdk = createBrowserBbSdk({
  baseUrl: BASE_URL,
  fetch: fetchWithAppSurface,
});

export { BbHttpError } from "@bb/sdk/browser";
