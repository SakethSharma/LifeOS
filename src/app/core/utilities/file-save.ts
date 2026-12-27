/**
 * Saving a generated file (a receipt PNG) on every platform LifeOS runs on.
 *
 * Browser / PWA: an <a download> click on a blob: URL — the browser puts the
 * file in its download folder.
 * Android app: the web view ignores that click, so the bytes go to the app's
 * native ReceiptFiles plugin, which writes to Downloads (Android 10+) or the
 * app's own Download folder (Android 7–9).
 */

export interface NativeSaveResult {
  location: 'downloads' | 'app';
  displayPath: string;
  fileName: string;
}

export interface FileSaveDeps {
  /** Running inside the Android app with the ReceiptFiles plugin available. */
  nativeAvailable: boolean;
  nativeSave: (args: { fileName: string; mimeType: string; base64: string }) => Promise<NativeSaveResult>;
  browserDownload: (blob: Blob, fileName: string) => void;
}

export type FileSaveOutcome =
  | { ok: true; via: 'browser' | 'native'; message: string }
  | { ok: false; message: string };

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export interface FileSaveLabels {
  /** What the file is, for messages: "Receipt" (default) or "Report". */
  label?: string;
  /** Whether the screen offers Share as an alternative (default true). */
  canShare?: boolean;
}

export async function saveGeneratedFile(blob: Blob, fileName: string, deps: FileSaveDeps, labels: FileSaveLabels = {}): Promise<FileSaveOutcome> {
  const label = labels.label ?? 'Receipt';
  const canShare = labels.canShare ?? true;
  if (deps.nativeAvailable) {
    try {
      const base64 = await blobToBase64(blob);
      const result = await deps.nativeSave({ fileName, mimeType: blob.type || 'image/png', base64 });
      const message =
        result.location === 'downloads'
          ? `${label} saved to Downloads as ${result.fileName}.`
          : `${label} saved as ${result.fileName} in ${result.displayPath.replace(/\/[^/]+$/, '')} (this Android version doesn't let apps write to Downloads without extra storage permission).${canShare ? ' Use Share to send it anywhere.' : ''}`;
      return { ok: true, via: 'native', message };
    } catch (err) {
      const reason = (err as { message?: string })?.message;
      return {
        ok: false,
        message: `The ${label.toLowerCase()} couldn't be saved on this phone${reason ? `: ${reason}` : '.'}${canShare ? ' Try Share instead.' : ''}`,
      };
    }
  }

  try {
    deps.browserDownload(blob, fileName);
    return { ok: true, via: 'browser', message: `${label} downloaded as ${fileName}. Find it in your Downloads folder.` };
  } catch (err) {
    const reason = (err as { message?: string })?.message;
    return { ok: false, message: `The browser blocked the download${reason ? `: ${reason}` : '.'}` };
  }
}
