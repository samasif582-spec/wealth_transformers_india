import { clear, get, set } from 'idb-keyval';

const STATUS_RANK: Record<string, number> = {
  QUEUED: 0,
  SENT: 1,
  DELIVERED: 2,
  READ: 3,
  FAILED: 4,
  UNDELIVERABLE: 5,
  RECEIVED: 6,
};

export function pickHigherStatus(current?: string, incoming?: string): string {
  if (!incoming) return current || 'QUEUED';
  if (!current) return incoming;
  const curRank = STATUS_RANK[current.toUpperCase()] ?? -1;
  const nextRank = STATUS_RANK[incoming.toUpperCase()] ?? -1;
  return nextRank >= curRank ? incoming : current;
}

export function getCachedValueSync<T>(key: string): T | undefined {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

export async function getCachedValue<T>(key: string): Promise<T | undefined> {
  const syncVal = getCachedValueSync<T>(key);
  if (syncVal !== undefined) return syncVal;
  try {
    return await get<T>(key);
  } catch {
    return undefined;
  }
}

export async function setCachedValue<T>(key: string, value: T): Promise<void> {
  try {
    let lsValue: any = value;
    if (key.startsWith('wt:msgs:') && value && typeof value === 'object' && Array.isArray((value as any).messages)) {
      const payload = value as any;
      lsValue = {
        ...payload,
        messages: payload.messages.slice(-100),
      };
    }
    const serialized = JSON.stringify(lsValue);
    try {
      window.localStorage.setItem(key, serialized);
    } catch {
      // Evict older per-client message caches from localStorage on quota pressure
      for (let i = window.localStorage.length - 1; i >= 0; i--) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith('wt:msgs:') && k !== key) {
          window.localStorage.removeItem(k);
        }
      }
      try {
        window.localStorage.setItem(key, serialized);
      } catch {
        // ignore if still over quota
      }
    }
  } catch {
    // ignore localStorage errors
  }
  try {
    await set(key, value);
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Clears all cached PII (messages, chat lists, legacy auth session) from
 * localStorage and IndexedDB on logout/session clear.
 */
export async function clearAllPiiCaches(): Promise<void> {
  try {
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (
        k &&
        (k.startsWith('wt:msgs:') ||
          k.startsWith('wt:chat-list:') ||
          k === 'wt_auth_session')
      ) {
        window.localStorage.removeItem(k);
      }
    }
  } catch {
    // ignore localStorage errors
  }
  try {
    await clear();
  } catch {
    // ignore IndexedDB errors
  }
}

/**
 * Compresses large image files on-device (max 1600px edge, JPEG 0.82)
 * before uploading, just like WhatsApp Web.
 */
export async function compressImageIfNeeded(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.size < 250 * 1024) {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.82),
    );
    if (!blob || blob.size >= file.size) {
      return file;
    }
    const baseName = file.name.replace(/\.[^.]+$/, '');
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}
