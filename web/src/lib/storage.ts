export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
export function availableStorage(name: 'localStorage' | 'sessionStorage'): StorageLike | undefined {
  try { return window[name] } catch { return undefined }
}
export function readStored(storage: StorageLike | undefined, key: string): string | null {
  try { return storage?.getItem(key) ?? null } catch { return null }
}
export function writeStored(storage: StorageLike | undefined, key: string, value: string): boolean {
  try { if (!storage) return false; storage.setItem(key, value); return true } catch { return false }
}
export function removeStored(storage: StorageLike | undefined, key: string): void {
  try { storage?.removeItem(key) } catch { /* Persistence is optional; scoped memory is always cleared. */ }
}
