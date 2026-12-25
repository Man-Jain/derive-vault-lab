import fs from "fs";
import os from "os";
import path from "path";

const CACHE_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), ".data-cache")
  : path.join(process.cwd(), ".data-cache");

function ensureCacheDir() {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
}

function sanitizeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9._-]/g, "_");
}

interface CacheEnvelope<T> {
  cachedAt: number;
  ttlMs: number;
  data: T;
}

export function readCache<T>(key: string): T | null {
  try {
    const file = path.join(CACHE_DIR, `${sanitizeKey(key)}.json`);
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, "utf-8");
    const parsed = JSON.parse(raw) as CacheEnvelope<T>;
    if (Date.now() - parsed.cachedAt > parsed.ttlMs) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeCache<T>(key: string, data: T, ttlMs: number): void {
  try {
    ensureCacheDir();
    const file = path.join(CACHE_DIR, `${sanitizeKey(key)}.json`);
    const envelope: CacheEnvelope<T> = {
      cachedAt: Date.now(),
      ttlMs,
      data,
    };
    fs.writeFileSync(file, JSON.stringify(envelope), "utf-8");
  } catch {
    // non-fatal cache write error
  }
}

export async function withCache<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  forceRefresh = false
): Promise<T> {
  if (!forceRefresh) {
    const hit = readCache<T>(key);
    if (hit !== null) return hit;
  }
  const fresh = await loader();
  writeCache(key, fresh, ttlMs);
  return fresh;
}
