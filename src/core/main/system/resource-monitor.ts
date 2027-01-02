import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

import type { MonitorDisk, MonitorSnapshot } from '../../shared/control';

/**
 * Host resource sampling for the controller's "Monitor" tab.
 *
 * Everything here is best-effort and dependency-free:
 *  - CPU / memory / uptime come from Node's built-in `os`.
 *  - Disks come from `fs.statfsSync` (Windows drive letters C:..Z: / POSIX root).
 *  - Network throughput is derived from the byte counters of `netstat -e`
 *    (Windows) or `/proc/net/dev` (Linux dev hosts).
 *
 * Sampling is only driven while at least one authenticated client is
 * subscribed to `monitor_state`, so an idle daemon does no extra work.
 */

type CpuSample = {
  idle: number;
  total: number;
  cores: Array<{ idle: number; total: number }>;
};

type NetCounters = {
  received: number;
  sent: number;
};

type NetSample = NetCounters & { timestamp: number };

type NetworkRates = {
  receivedBytesPerSec: number;
  sentBytesPerSec: number;
};

const DISK_REFRESH_MS = 5_000;
const NET_COMMAND_TIMEOUT_MS = 5_000;
const ZERO_NETWORK: NetworkRates = { receivedBytesPerSec: 0, sentBytesPerSec: 0 };

const readCpuSample = (): CpuSample => {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  const cores = cpus.map((cpu) => {
    const times = cpu.times;
    const coreTotal = times.user + times.nice + times.sys + times.idle + times.irq;
    idle += times.idle;
    total += coreTotal;
    return { idle: times.idle, total: coreTotal };
  });
  return { idle, total, cores };
};

const toPercent = (busyDelta: number, totalDelta: number): number => {
  if (totalDelta <= 0) return 0;
  return Math.min(100, Math.max(0, (busyDelta / totalDelta) * 100));
};

const readDisks = (): MonitorDisk[] => {
  const disks: MonitorDisk[] = [];

  const add = (name: string, root: string): void => {
    try {
      const stats = fs.statfsSync(root, { bigint: true });
      const totalBytes = stats.blocks * stats.bsize;
      const freeBytes = stats.bavail * stats.bsize;
      if (totalBytes <= 0n) return;
      disks.push({
        name,
        totalBytes: Number(totalBytes),
        freeBytes: Number(freeBytes),
        usedBytes: Number(totalBytes - freeBytes),
      });
    } catch {
      /* Drive not present or not readable — skip it. */
    }
  };

  if (process.platform === 'win32') {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      add(`${letter}:`, `${letter}:\\`);
    }
  } else {
    add('/', '/');
  }

  return disks;
};

/**
 * Parse `netstat -e`. Prefer the "Bytes / 字节" counter row; fall back to the
 * first line carrying two numeric columns. The fallback exists because on a
 * non-UTF-8 console the localised label can come out as mojibake, so matching
 * the words alone is not enough — the numbers always are.
 */
export const parseNetstatE = (output: string): NetCounters | null => {
  // 1) Labelled row wins when it survives the console encoding.
  const labelled = output.match(/^\s*(?:bytes|字节)\s+(\d+)\s+(\d+)\s*$/im);
  if (labelled) return { received: Number(labelled[1]), sent: Number(labelled[2]) };

  // 2) Fallback: first line with two trailing numbers.
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*\S.*?\s+(\d+)\s+(\d+)\s*$/);
    if (match) {
      return { received: Number(match[1]), sent: Number(match[2]) };
    }
  }
  return null;
};

const readNetCountersWindows = (): Promise<NetCounters | null> =>
  new Promise((resolve) => {
    execFile(
      'netstat.exe',
      ['-e'],
      { windowsHide: true, timeout: NET_COMMAND_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(parseNetstatE(stdout));
      },
    );
  });

const readNetCountersLinux = async (): Promise<NetCounters | null> => {
  try {
    const text = await fs.promises.readFile('/proc/net/dev', 'utf8');
    let received = 0;
    let sent = 0;

    for (const line of text.split('\n').slice(2)) {
      const columns = line.trim().split(/\s+/);
      if (columns.length < 10) continue;
      const name = columns[0].replace(/:$/, '');
      if (name === 'lo') continue;
      received += Number(columns[1]);
      sent += Number(columns[9]);
    }

    if (!Number.isFinite(received) || !Number.isFinite(sent)) return null;
    return { received, sent };
  } catch {
    return null;
  }
};

const readNetCounters = (): Promise<NetCounters | null> => {
  if (process.platform === 'win32') return readNetCountersWindows();
  if (process.platform === 'linux') return readNetCountersLinux();
  return Promise.resolve(null);
};

export class ResourceMonitor {
  private previousCpu: CpuSample | null = null;
  private previousNet: NetSample | null = null;
  private disks: MonitorDisk[] = [];
  private disksRefreshedAt = 0;
  private cpuPercent = 0;
  private perCorePercent: number[] = [];
  private network: NetworkRates = ZERO_NETWORK;

  async sample(): Promise<MonitorSnapshot> {
    const nowMs = Date.now();

    this.sampleCpu();
    await this.sampleNetwork(nowMs);

    if (nowMs - this.disksRefreshedAt >= DISK_REFRESH_MS) {
      this.disks = readDisks();
      this.disksRefreshedAt = nowMs;
    }

    const totalMemory = os.totalmem();
    const freeMemory = os.freemem();
    const usedMemory = Math.max(0, totalMemory - freeMemory);

    return {
      cpu: {
        cores: this.perCorePercent.length,
        perCorePercent: this.perCorePercent,
        percent: this.cpuPercent,
      },
      disks: this.disks,
      hostname: os.hostname(),
      memory: {
        freeBytes: freeMemory,
        percent: totalMemory > 0 ? (usedMemory / totalMemory) * 100 : 0,
        totalBytes: totalMemory,
        usedBytes: usedMemory,
      },
      network: this.network,
      platform: `${os.platform()} ${os.release()}`,
      timestamp: nowMs,
      uptimeSeconds: os.uptime(),
    };
  }

  private sampleCpu(): void {
    const current = readCpuSample();
    const previous = this.previousCpu;

    if (previous) {
      const totalDelta = current.total - previous.total;
      const idleDelta = current.idle - previous.idle;
      this.cpuPercent = toPercent(totalDelta - idleDelta, totalDelta);
      this.perCorePercent = current.cores.map((core, index) => {
        const previousCore = previous.cores[index];
        if (!previousCore) return 0;
        const coreTotal = core.total - previousCore.total;
        const coreIdle = core.idle - previousCore.idle;
        return toPercent(coreTotal - coreIdle, coreTotal);
      });
    } else {
      // First sample has no baseline yet — still expose one zeroed bar per core
      // so the UI renders the per-core grid immediately.
      this.perCorePercent = current.cores.map(() => 0);
    }

    this.previousCpu = current;
  }

  private async sampleNetwork(nowMs: number): Promise<void> {
    const current = await readNetCounters();
    if (!current) return;

    const previous = this.previousNet;
    if (previous) {
      const elapsedSec = (nowMs - previous.timestamp) / 1000;
      if (elapsedSec > 0) {
        const rxDelta = current.received - previous.received;
        const txDelta = current.sent - previous.sent;
        if (rxDelta < 0 || txDelta < 0) {
          // Counter reset / wrap-around: keep the last known rates instead of
          // publishing a bogus spike, but rebase the baseline on this sample.
        } else {
          this.network = {
            receivedBytesPerSec: rxDelta / elapsedSec,
            sentBytesPerSec: txDelta / elapsedSec,
          };
        }
      }
    }

    this.previousNet = { ...current, timestamp: nowMs };
  }
}
