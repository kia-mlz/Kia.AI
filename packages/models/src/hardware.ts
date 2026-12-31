import { statfs } from "node:fs/promises";
import { arch, cpus, freemem, platform, totalmem } from "node:os";
import { kiaHome } from "@kia/shared";

export interface HardwareInfo {
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCount: number;
  totalMemoryBytes: number;
  freeMemoryBytes: number;
  /** Free disk space at the data folder, when it can be read. */
  availableDiskBytes?: number;
}

/**
 * Read hardware facts from the operating system. Nothing here is guessed:
 * memory and CPU come from `node:os`, disk from `statfs` on the Kia data
 * folder.
 */
export async function detectHardware(options: { diskPath?: string } = {}): Promise<HardwareInfo> {
  const cpuList = cpus();
  const first = cpuList[0];
  const info: HardwareInfo = {
    platform: platform(),
    arch: arch(),
    cpuModel: first?.model ?? "unknown",
    cpuCount: cpuList.length,
    totalMemoryBytes: totalmem(),
    freeMemoryBytes: freemem(),
  };
  try {
    const stats = await statfs(options.diskPath ?? kiaHome());
    const available = Number(stats.bavail) * Number(stats.bsize);
    if (Number.isFinite(available) && available >= 0) info.availableDiskBytes = available;
  } catch {
    // Disk size is optional. The report still works without it.
  }
  return info;
}

/** Human-friendly size, for reports and CLI output. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "?";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}
