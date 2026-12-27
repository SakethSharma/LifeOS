import { Capacitor, registerPlugin } from '@capacitor/core';
import type { NativeSaveResult } from '../utilities/file-save';

/** android/app/src/main/java/com/sakethsharma/lifeos/files/ReceiptFilesPlugin.java (both APK flavors). */
interface ReceiptFilesPlugin {
  saveToDownloads(options: { fileName: string; mimeType: string; base64: string }): Promise<NativeSaveResult>;
  share(options: { fileName: string; mimeType: string; base64: string; title?: string }): Promise<void>;
}

export const ReceiptFiles = registerPlugin<ReceiptFilesPlugin>('ReceiptFiles');

export function receiptFilesAvailable(): boolean {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('ReceiptFiles');
}
