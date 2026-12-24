import { downloadBlob } from '../services/exports';
import type { ExportPathSpec } from './filenames';
import type { BistroDesktopApi, DesktopStorageConfig } from '../vite-env.d';

export function getDesktopApi(): BistroDesktopApi | null {
  if (typeof window === 'undefined') return null;
  return window.bistroDesktop?.isDesktop ? window.bistroDesktop : null;
}

export function isDesktopApp(): boolean {
  return getDesktopApi() !== null;
}

export function getRuntimeAppVersion(): string {
  return typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0';
}

export async function getDesktopStorageConfig(): Promise<DesktopStorageConfig | null> {
  const api = getDesktopApi();
  if (!api) return null;
  return api.getStorageConfig();
}

export async function saveExportArtifact(input: {
  spec: ExportPathSpec;
  bytes: Uint8Array;
  mimeType: string;
  promptSaveAs?: boolean;
}): Promise<{
  savedToDisk: boolean;
  canceled: boolean;
  filePath: string | null;
  folderPath: string | null;
  displayName: string;
}> {
  const api = getDesktopApi();
  if (api) {
    const res = await api.saveExportFile({
      subParts: input.spec.subParts,
      fileName: input.spec.fileName,
      bytes: input.bytes,
      promptSaveAs: input.promptSaveAs,
    });
    return {
      savedToDisk: !res.canceled,
      canceled: res.canceled,
      filePath: res.filePath,
      folderPath: res.folderPath,
      displayName: res.filePath ?? input.spec.fileName,
    };
  }

  downloadBlob(input.bytes, input.spec.fileName, input.mimeType);
  return {
    savedToDisk: false,
    canceled: false,
    filePath: null,
    folderPath: null,
    displayName: input.spec.fileName,
  };
}
