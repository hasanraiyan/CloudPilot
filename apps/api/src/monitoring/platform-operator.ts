import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maxSize = 4096;

/** Explicit local grants. Reopen the trusted file on every decision to observe revocation. */
export function platformOperatorCheck(path: string | undefined) {
  return async (userId: string): Promise<boolean> => {
    if (!path || !isAbsolute(path) || !uuid.test(userId)) return false;
    try {
      const file = await open(path, "r");
      try {
        if (!(await file.stat()).isFile()) return false;
        const buffer = Buffer.alloc(maxSize + 1);
        let size = 0;
        while (size < buffer.length) {
          const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
          if (bytesRead === 0) break;
          size += bytesRead;
        }
        if (size > maxSize) return false;
        const entries = buffer.subarray(0, size).toString("utf8").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        return entries.length <= 100 && entries.every((entry) => uuid.test(entry)) && entries.includes(userId);
      } finally {
        await file.close();
      }
    } catch {
      return false;
    }
  };
}
