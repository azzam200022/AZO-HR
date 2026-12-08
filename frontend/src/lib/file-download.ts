import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ""));
    } catch {
      // fall back to ASCII filename
    }
  }
  const asciiMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;]+)/i.exec(header);
  const raw = asciiMatch?.[1] ?? asciiMatch?.[2];
  return raw ? raw.trim().replace(/^["']|["']$/g, "") : null;
}

function isShareCancelledError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const msg = "message" in error && typeof error.message === "string" ? error.message.toLowerCase() : "";
  return msg.includes("cancel") || msg.includes("abort");
}

export async function saveFileBytes(
  bytes: Uint8Array,
  filename: string,
  mimeType: string,
  title: string,
): Promise<"downloaded" | "shared" | "cancelled"> {
  if (Capacitor.isNativePlatform()) {
    const base64 = uint8ArrayToBase64(bytes);
    const written = await Filesystem.writeFile({
      path: filename,
      data: base64,
      directory: Directory.Cache,
    });
    try {
      await Share.share({
        title,
        text: title,
        url: written.uri,
        dialogTitle: title,
      });
      return "shared";
    } catch (error) {
      if (isShareCancelledError(error)) return "cancelled";
      throw error;
    }
  }

  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 15_000);
  return "downloaded";
}
