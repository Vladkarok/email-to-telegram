import { isIPv6 } from "node:net";

/**
 * Decides when the body of an upload may be read into memory.
 *
 * All admitted uploads together stay within `totalBytes`, a share of which is
 * kept for small ones. Until its signature is checked an upload also counts
 * against its source. An upload that does not fit waits for a moment. If the
 * room it needs is held by unverified uploads that will not be done in that
 * time, the slowest of them make way. When too many are waiting, the last in
 * turn is refused. Sources that have sent a valid signature before go first in
 * all of this.
 */
export interface UploadBudgetLimits {
  /** Declared bytes of all admitted uploads together. Has to fit the largest upload. */
  totalBytes: number;
  /** An upload up to this size is small. */
  smallUploadBytes: number;
  /** The part of `totalBytes` that small uploads can use while a large one waits. */
  smallShareBytes: number;
  /** What one source may have admitted before a signature is checked, per size class. */
  unverifiedPerSource: { large: SourceLimit; small: SourceLimit };
  waiting: number;
  waitingPerSource: number;
  maxWaitMs: number;
}

interface SourceLimit {
  uploads: number;
  bytes: number;
}

export interface UploadRequest {
  /** Uploads with the same source share its limits, see `uploadSource`. */
  source: string;
  /** Declared size. */
  bytes: number;
  /** Bytes that have arrived since the upload was admitted. */
  received: () => number;
  /** Ends the upload to make room. False when its body is complete already. */
  displace: () => boolean;
}

export interface UploadReservation {
  /** False when the upload has to be refused. It is released then. */
  readonly admitted: Promise<boolean>;
  /** The signature is valid: stop counting the upload against its source. */
  verified(): void;
  /** Gives everything back, also while still waiting. Later calls do nothing. */
  release(): void;
}

type SizeClass = "large" | "small";

interface Upload extends UploadRequest {
  size: SizeClass;
  state: "waiting" | "unverified" | "verified" | "released";
  settle: (admitted: boolean) => void;
  timer?: NodeJS.Timeout;
  /** Progress at the start of the interval that is being measured. */
  measuredAt: number;
  measuredBytes: number;
  /** How long the rest will take at the last measured speed; unknown at first. */
  remainingMs: number | null;
}

interface SourceUsage {
  waiting: number;
  unverified: Record<SizeClass, SourceLimit>;
  /** Number of the last admission; sources take turns by it. */
  lastAdmission: number;
}

/** Speed is measured over at least this long, so a new upload has this much time to get going. */
export const UPLOAD_MEASURE_MS = 1_000;
const CHECK_INTERVAL_MS = 250;
/** The Worker and a proxy have few addresses; this only keeps the list from growing. */
const MAX_KNOWN_SOURCES = 256;

export class UploadBudget {
  private readonly usedBytes: Record<SizeClass, number> = { large: 0, small: 0 };
  private readonly queue = new Set<Upload>();
  private readonly unverified = new Set<Upload>();
  private readonly sources = new Map<string, SourceUsage>();
  /** Sources of valid signatures, the latest last. */
  private readonly known = new Set<string>();
  private admissions = 0;
  private checkTimer: NodeJS.Timeout | undefined;

  constructor(private readonly limits: UploadBudgetLimits) {}

  reserve(request: UploadRequest): UploadReservation {
    let settle!: (admitted: boolean) => void;
    const admitted = new Promise<boolean>((resolve) => (settle = resolve));
    const upload: Upload = {
      ...request,
      size: request.bytes <= this.limits.smallUploadBytes ? "small" : "large",
      state: "waiting",
      settle,
      measuredAt: 0,
      measuredBytes: 0,
      remainingMs: null,
    };
    this.enqueue(upload);
    return {
      admitted,
      verified: () => {
        if (upload.state !== "unverified") return;
        this.leaveSource(upload);
        upload.state = "verified";
        this.remember(upload.source);
        this.admitWaiting();
      },
      release: () => this.release(upload),
    };
  }

  private enqueue(upload: Upload): void {
    this.queue.add(upload);
    const usage = this.usageOf(upload.source);
    usage.waiting++;
    this.admitWaiting();
    if (upload.state === "waiting") this.displaceSlowUploads();
    this.checkWhileBusy();
    if (upload.state !== "waiting") return;
    if (usage.waiting > this.limits.waitingPerSource) this.release(upload);
    else if (this.queue.size > this.limits.waiting) this.releaseLastInTurn();
    if (upload.state !== "waiting") return;
    upload.timer = setTimeout(() => this.release(upload), this.limits.maxWaitMs);
    upload.timer.unref();
  }

  private remember(source: string): void {
    this.known.delete(source);
    this.known.add(source);
    if (this.known.size <= MAX_KNOWN_SOURCES) return;
    for (const oldest of this.known) {
      this.known.delete(oldest);
      return;
    }
  }

  /** 0 for a source that has sent a valid signature, 1 for others. */
  private rank({ source }: Upload): number {
    return this.known.has(source) ? 0 : 1;
  }

  /** Sources take turns, so many waiting uploads of one do not hold up another. */
  private waitingInTurn(): Upload[] {
    // The queue is in order of arrival and sorting keeps that order for equals.
    return [...this.queue].sort(
      (a, b) =>
        this.rank(a) - this.rank(b) ||
        this.usageOf(a.source).lastAdmission - this.usageOf(b.source).lastAdmission,
    );
  }

  private releaseLastInTurn(): void {
    const last = this.waitingInTurn().at(-1);
    if (last) this.release(last);
  }

  private admitWaiting(): void {
    let next = this.nextThatFits();
    while (next) {
      this.admit(next);
      next = this.nextThatFits();
    }
  }

  private nextThatFits(): Upload | undefined {
    const held = { large: false, small: false };
    for (const upload of this.waitingInTurn()) {
      if (held[upload.size] || !this.fitsSource(upload)) continue;
      if (this.fitsTotal(upload, held.large)) return upload;
      // Later ones of its class do not overtake it.
      held[upload.size] = true;
    }
    return undefined;
  }

  private admit(upload: Upload): void {
    this.dequeue(upload);
    const usage = this.usageOf(upload.source);
    usage.lastAdmission = ++this.admissions;
    usage.unverified[upload.size].uploads++;
    usage.unverified[upload.size].bytes += upload.bytes;
    this.usedBytes[upload.size] += upload.bytes;
    this.unverified.add(upload);
    upload.state = "unverified";
    upload.measuredAt = performance.now();
    upload.settle(true);
  }

  private fitsSource({ source, bytes, size }: Upload, without: readonly Upload[] = []): boolean {
    const used = this.usageOf(source).unverified[size];
    const freed = without.filter((each) => each.source === source && each.size === size);
    const uploads = used.uploads - freed.length;
    if (uploads === 0) return true;
    const limit = this.limits.unverifiedPerSource[size];
    return uploads < limit.uploads && used.bytes - totalBytes(freed) + bytes <= limit.bytes;
  }

  private fitsTotal(
    { bytes, size }: Upload,
    largeIsWaiting: boolean,
    without: readonly Upload[] = [],
  ): boolean {
    const { large, small } = this.usedBytes;
    if (large + small - totalBytes(without) + bytes > this.limits.totalBytes) return false;
    if (size === "large" || !largeIsWaiting) return true;
    const freed = totalBytes(without.filter((each) => each.size === "small"));
    return small - freed + bytes <= this.limits.smallShareBytes;
  }

  private release(upload: Upload): void {
    this.giveBack(upload);
    this.admitWaiting();
  }

  private giveBack(upload: Upload): void {
    const { state } = upload;
    if (state === "released") return;
    if (state === "waiting") this.dequeue(upload);
    else this.usedBytes[upload.size] -= upload.bytes;
    if (state === "unverified") this.leaveSource(upload);
    upload.state = "released";
    upload.settle(false);
    this.forgetIdleSource(upload.source);
  }

  private checkWhileBusy(): void {
    if (this.checkTimer) return;
    this.checkTimer = setInterval(() => {
      this.measureProgress();
      if (this.queue.size > 0) this.displaceSlowUploads();
      if (this.queue.size > 0 || this.unverified.size > 0) return;
      clearInterval(this.checkTimer);
      this.checkTimer = undefined;
    }, CHECK_INTERVAL_MS);
    this.checkTimer.unref();
  }

  private measureProgress(): void {
    const now = performance.now();
    for (const upload of this.unverified) {
      const elapsed = now - upload.measuredAt;
      if (elapsed < UPLOAD_MEASURE_MS) continue;
      const received = upload.received();
      const missing = Math.max(upload.bytes - received, 0);
      const arrived = received - upload.measuredBytes;
      upload.remainingMs = missing === 0 ? 0 : (missing * elapsed) / arrived;
      upload.measuredAt = now;
      upload.measuredBytes = received;
    }
  }

  /** For the first upload in turn that gets room this way. */
  private displaceSlowUploads(): void {
    const slowest = [...this.unverified]
      .filter(({ remainingMs }) => remainingMs !== null && remainingMs > this.limits.maxWaitMs)
      .sort(
        (a, b) =>
          this.rank(b) - this.rank(a) ||
          (a.remainingMs === b.remainingMs ? 0 : (b.remainingMs ?? 0) - (a.remainingMs ?? 0)),
      );
    if (slowest.length === 0) return;
    const held = { large: false, small: false };
    for (const upload of this.waitingInTurn()) {
      if (held[upload.size]) continue;
      const rank = this.rank(upload);
      const candidates = slowest.filter((each) => this.rank(each) >= rank);
      const displaced = this.roomFor(upload, held.large, candidates);
      if (displaced.length > 0) {
        for (const each of displaced) if (each.displace()) this.giveBack(each);
        // The room is for this upload, also when another one is before it by now.
        if (this.fitsSource(upload) && this.fitsTotal(upload, held.large)) this.admit(upload);
        this.admitWaiting();
        return;
      }
      // It would not let later ones of its class take the room.
      if (this.fitsSource(upload)) held[upload.size] = true;
    }
  }

  /** The first of `candidates` without which the upload fits; none when that is not enough. */
  private roomFor(
    upload: Upload,
    largeIsWaiting: boolean,
    candidates: readonly Upload[],
  ): Upload[] {
    const displaced: Upload[] = [];
    for (const each of candidates) {
      if (this.fitsSource(upload, displaced)) break;
      if (each.source === upload.source && each.size === upload.size) displaced.push(each);
    }
    if (!this.fitsSource(upload, displaced)) return [];
    for (const each of candidates) {
      if (this.fitsTotal(upload, largeIsWaiting, displaced)) break;
      if (!displaced.includes(each)) displaced.push(each);
    }
    return this.fitsTotal(upload, largeIsWaiting, displaced) ? displaced : [];
  }

  private dequeue(upload: Upload): void {
    clearTimeout(upload.timer);
    this.queue.delete(upload);
    this.usageOf(upload.source).waiting--;
  }

  private leaveSource(upload: Upload): void {
    this.unverified.delete(upload);
    const used = this.usageOf(upload.source).unverified[upload.size];
    used.uploads--;
    used.bytes -= upload.bytes;
    this.forgetIdleSource(upload.source);
  }

  private usageOf(source: string): SourceUsage {
    let usage = this.sources.get(source);
    if (!usage) {
      usage = {
        waiting: 0,
        unverified: { large: { uploads: 0, bytes: 0 }, small: { uploads: 0, bytes: 0 } },
        lastAdmission: 0,
      };
      this.sources.set(source, usage);
    }
    return usage;
  }

  private forgetIdleSource(source: string): void {
    const usage = this.sources.get(source);
    if (!usage) return;
    const { large, small } = usage.unverified;
    if (usage.waiting + large.uploads + small.uploads === 0) this.sources.delete(source);
  }
}

function totalBytes(uploads: readonly Upload[]): number {
  return uploads.reduce((sum, { bytes }) => sum + bytes, 0);
}

/**
 * Who an address belongs to, as far as limits go: an IPv4 address itself, and
 * the /64 network of an IPv6 address, which is what one customer gets.
 */
export function uploadSource(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped?.[1]) return mapped[1];
  if (!isIPv6(address)) return address;
  const [head = "", tail] = address.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const last = tail ? tail.split(":") : [];
    // An IPv4 address at the end takes the place of two groups.
    const missing = 8 - groups.length - last.length - (tail.includes(".") ? 1 : 0);
    groups.push(...Array<string>(Math.max(missing, 0)).fill("0"), ...last);
  }
  const network = groups.slice(0, 4).map((group) => Number.parseInt(group, 16).toString(16));
  return `${network.join(":")}::/64`;
}
