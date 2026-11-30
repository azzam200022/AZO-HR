const STORAGE_KEY = "azo-location-disclosure-version";
const CURRENT_VERSION = "background-location-v2";

export function hasAcceptedCurrentLocationDisclosure(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === CURRENT_VERSION;
  } catch {
    return false;
  }
}

export function rememberCurrentLocationDisclosure(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, CURRENT_VERSION);
  } catch {
    // The disclosure still applies for this attempt if browser storage is unavailable.
  }
}
