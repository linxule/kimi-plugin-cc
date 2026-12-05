import { constants as fsConstants } from "node:fs";
import { open } from "node:fs/promises";

export type SmallFileRead =
  | { readonly kind: "absent" }
  | { readonly kind: "ok"; readonly contents: string }
  | { readonly kind: "unreadable"; readonly reason: string };

/**
 * Read a small file with the same no-follow, size-capped posture as the
 * config lock reader in runtime/hooks/config-safety.ts. Never partial-reads:
 * an oversized file refuses rather than being silently truncated.
 */
export async function readSmallFileSafe(filePath: string, maxBytes: number): Promise<SmallFileRead> {
  let handle;
  try {
    handle = await open(
      filePath,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { kind: "absent" };
    if (code === "ELOOP") return { kind: "unreadable", reason: "path is a symbolic link" };
    return { kind: "unreadable", reason: (error as Error).message };
  }
  try {
    const stats = await handle.stat({ bigint: true });
    if (!stats.isFile()) return { kind: "unreadable", reason: "not a regular file" };
    if (stats.size > BigInt(maxBytes)) {
      return { kind: "unreadable", reason: `exceeds ${maxBytes} byte cap` };
    }
    const size = Number(stats.size);
    const buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await handle.read(buffer, offset, size - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return { kind: "ok", contents: buffer.subarray(0, offset).toString("utf8") };
  } finally {
    await handle.close().catch(() => undefined);
  }
}
