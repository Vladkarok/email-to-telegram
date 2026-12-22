import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  UPLOAD_MEASURE_MS,
  UploadBudget,
  uploadSource,
  type UploadBudgetLimits,
  type UploadReservation,
} from "../../../src/http/uploadBudget.js";

const LIMITS: UploadBudgetLimits = {
  totalBytes: 100,
  smallUploadBytes: 5,
  smallShareBytes: 20,
  unverifiedPerSource: {
    large: { uploads: 2, bytes: 60 },
    small: { uploads: 3, bytes: 12 },
  },
  waiting: 5,
  waitingPerSource: 3,
  maxWaitMs: 5_000,
};

describe("UploadBudget", () => {
  let budget: UploadBudget;

  beforeEach(() => {
    vi.useFakeTimers();
    budget = new UploadBudget(LIMITS);
  });
  afterEach(() => vi.useRealTimers());

  interface TestUpload extends UploadReservation {
    displaced: () => boolean;
    outcome: () => Promise<boolean | "waiting">;
  }

  /** `speed` is in bytes per second. */
  function reserve(source: string, bytes: number, speed = 0, canDisplace = true): TestUpload {
    const startedAt = performance.now();
    let displaced = false;
    const reservation = budget.reserve({
      source,
      bytes,
      received: () => Math.min(((performance.now() - startedAt) / 1_000) * speed, bytes),
      displace: () => (displaced = canDisplace),
    });
    return {
      ...reservation,
      displaced: () => displaced,
      outcome: () =>
        Promise.race([reservation.admitted, Promise.resolve().then(() => "waiting" as const)]),
    };
  }
  function verified(source: string, bytes: number): TestUpload {
    const reservation = reserve(source, bytes);
    reservation.verified();
    return reservation;
  }
  const outcomes = (...uploads: TestUpload[]) =>
    Promise.all(uploads.map((upload) => upload.outcome()));

  it("admits uploads up to the total and the next one when room is made", async () => {
    const first = verified("a", 60);
    expect(await verified("b", 40).outcome()).toBe(true);
    const third = reserve("c", 1);
    expect(await third.outcome()).toBe("waiting");
    first.release();
    expect(await third.outcome()).toBe(true);
  });

  it("limits unverified uploads per source by number and bytes", async () => {
    const first = reserve("a", 10);
    expect(await reserve("a", 10).outcome()).toBe(true);
    const third = reserve("a", 10);
    expect(await third.outcome()).toBe("waiting");
    first.verified();
    expect(await third.outcome()).toBe(true);

    expect(await reserve("b", 50).outcome()).toBe(true);
    expect(await reserve("b", 11).outcome()).toBe("waiting");
  });

  it("counts small uploads of a source apart from its large ones", async () => {
    expect(await outcomes(reserve("a", 10), reserve("a", 10), reserve("a", 10))).toEqual([
      true,
      true,
      "waiting",
    ]);
    expect(await outcomes(reserve("a", 5), reserve("a", 5), reserve("a", 5))).toEqual([
      true,
      true,
      "waiting",
    ]);
  });

  it("does not let a source at its limit hold up the others", async () => {
    expect(await outcomes(reserve("a", 50), reserve("a", 50), reserve("b", 50))).toEqual([
      true,
      "waiting",
      true,
    ]);
  });

  it("keeps the order of arrival within a size when the total is used up", async () => {
    const first = verified("a", 90);
    const large = reserve("b", 50);
    const next = reserve("c", 10);
    expect(await outcomes(large, next)).toEqual(["waiting", "waiting"]);
    first.release();
    expect(await outcomes(large, next)).toEqual([true, true]);
  });

  it("keeps a share for small uploads while a large one waits", async () => {
    const first = verified("a", 80);
    const large = reserve("b", 50);
    for (let i = 0; i < 4; i++) expect(await verified("c", 5).outcome()).toBe(true);
    first.release();
    expect(await large.outcome()).toBe(true);
  });

  it("does not let small uploads take the room a large one waits for", async () => {
    const small = Array.from({ length: 10 }, () => verified("a", 5));
    const large = reserve("b", 60);
    expect(await large.outcome()).toBe("waiting");
    expect(await reserve("c", 5).outcome()).toBe("waiting");
    small.slice(0, 2).forEach((upload) => upload.release());
    expect(await large.outcome()).toBe(true);
  });

  it("lets sources take turns", async () => {
    const first = verified("x", 60);
    verified("y", 40);
    const waiting = [reserve("a", 50), reserve("a", 50), reserve("c", 50)];
    first.release();
    expect(await outcomes(...waiting)).toEqual([true, "waiting", "waiting"]);
    waiting[0]?.release();
    expect(await outcomes(...waiting)).toEqual([true, "waiting", true]);
  });

  it("lets sources of valid signatures go first", async () => {
    verified("known", 1).release();
    const first = verified("a", 100);
    const waiting = [reserve("b", 50), reserve("c", 50), reserve("known", 50)];
    first.release();
    expect(await outcomes(...waiting)).toEqual([true, "waiting", true]);
  });

  it("refuses an upload that waited too long", async () => {
    const first = verified("a", 100);
    const second = reserve("b", 1);
    vi.advanceTimersByTime(LIMITS.maxWaitMs - 1);
    expect(await second.outcome()).toBe("waiting");
    vi.advanceTimersByTime(1);
    expect(await second.outcome()).toBe(false);
    first.release();
    expect(await reserve("c", 100).outcome()).toBe(true);
  });

  it("refuses uploads over the waiting limits at once", async () => {
    verified("a", 100);
    const waiting = Array.from({ length: 3 }, () => reserve("b", 1));
    expect(await reserve("b", 1).outcome()).toBe(false);
    waiting.push(reserve("c", 1), reserve("d", 1));
    expect(await reserve("e", 1).outcome()).toBe(false);
    for (const upload of waiting) expect(await upload.outcome()).toBe("waiting");
  });

  it("refuses the last in turn when too many are waiting", async () => {
    verified("known", 1).release();
    const holder = verified("a", 100);
    const waiting = ["b", "c", "d", "e", "f"].map((source) => reserve(source, 1));
    const known = reserve("known", 1);
    expect(await outcomes(...waiting)).toEqual([...Array<string>(4).fill("waiting"), false]);
    holder.release();
    expect(await known.outcome()).toBe(true);
  });

  it("gives everything back once, in any state", async () => {
    const holder = verified("a", 100);
    const waiting = reserve("b", 100);
    waiting.release();
    expect(await waiting.admitted).toBe(false);
    waiting.verified();
    holder.release();
    holder.release();
    holder.verified();

    const unverified = reserve("a", 60);
    unverified.release();
    unverified.release();
    expect(await reserve("a", 60).outcome()).toBe(true);
    // Still 100 in total: a second release did not add to it.
    expect(await reserve("b", 41).outcome()).toBe("waiting");
  });

  it("stops checking when nothing is left", () => {
    reserve("a", 10).release();
    vi.advanceTimersByTime(1_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe("when unverified uploads are slow", () => {
    it("lets the slowest make way, once its speed is known", async () => {
      const slow = reserve("a", 50, 2);
      const slowest = reserve("b", 50, 1);
      const next = reserve("c", 50);
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS - 1);
      expect(await next.outcome()).toBe("waiting");
      vi.advanceTimersByTime(1);
      expect(await next.outcome()).toBe(true);
      expect([slow.displaced(), slowest.displaced()]).toEqual([false, true]);
    });

    it("displaces as many as the next one needs", async () => {
      const slow = [reserve("a", 30), reserve("b", 30), reserve("c", 30)];
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS);
      expect(await reserve("d", 60).outcome()).toBe(true);
      expect(slow.map((upload) => upload.displaced())).toEqual([true, true, false]);
    });

    it("displaces none while there is room", () => {
      const slow = reserve("a", 50);
      reserve("b", 50);
      vi.advanceTimersByTime(10_000);
      expect(slow.displaced()).toBe(false);
    });

    it("displaces none when that does not make enough room", async () => {
      const slow = reserve("a", 20);
      verified("b", 80);
      const large = reserve("c", 50);
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS);
      expect(await large.outcome()).toBe("waiting");
      expect(slow.displaced()).toBe(false);
    });

    it("gives the room to the upload it was made for", async () => {
      verified("a", 50);
      const slow = [reserve("b", 25, 1), reserve("c", 25, 2)];
      const large = reserve("d", 50);
      const small = reserve("e", 5);
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS);
      expect(slow.map((upload) => upload.displaced())).toEqual([true, true]);
      expect(await outcomes(large, small)).toEqual([true, "waiting"]);
    });

    it("displaces none for an upload that would not get the room", async () => {
      verified("a", 60);
      const slow = reserve("b", 20, 3);
      const waiting = [reserve("c", 60), reserve("d", 30)];
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS);
      expect(await outcomes(...waiting)).toEqual(["waiting", "waiting"]);
      expect(slow.displaced()).toBe(false);
    });

    it("leaves uploads alone that are done soon or verified", async () => {
      const steady = reserve("a", 50, 15);
      const held = verified("b", 50);
      const next = reserve("c", 50);
      vi.advanceTimersByTime(3_000);
      expect(await next.outcome()).toBe("waiting");
      expect([steady.displaced(), held.displaced()]).toEqual([false, false]);
    });

    it("notices an upload that stops after a quick start", async () => {
      let received = 49;
      const displace = vi.fn(() => true);
      budget.reserve({ source: "a", bytes: 50, received: () => received, displace });
      verified("b", 50);
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS);
      received = 49.01;
      const next = reserve("c", 50);
      expect(await next.outcome()).toBe("waiting");
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS);
      expect(displace).toHaveBeenCalledTimes(1);
      expect(await next.outcome()).toBe(true);
    });

    it("displaces an upload of the same source that is at its limit", async () => {
      const slow = [reserve("a", 30, 1), reserve("a", 30, 2)];
      const other = reserve("b", 10);
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS);
      expect(await reserve("a", 30).outcome()).toBe(true);
      expect([...slow, other].map((upload) => upload.displaced())).toEqual([true, false, false]);
    });

    it("displaces sources of valid signatures last, and only for each other", async () => {
      for (const source of ["known", "worker"]) verified(source, 1).release();
      const known = reserve("known", 50, 1);
      const other = reserve("a", 50, 2);
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS);
      expect(await reserve("b", 50).outcome()).toBe(true);
      expect([known.displaced(), other.displaced()]).toEqual([false, true]);

      const next = reserve("c", 60);
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS);
      expect(await next.outcome()).toBe("waiting");
      expect(await reserve("worker", 50).outcome()).toBe(true);
      expect(known.displaced()).toBe(false);
    });

    it("keeps the place of an upload that cannot be displaced any more", async () => {
      reserve("a", 100, 0, false);
      const next = reserve("b", 50);
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS);
      expect(await next.outcome()).toBe("waiting");
    });

    it("gives a small upload room when small ones hold it", async () => {
      for (const source of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]) {
        reserve(source, 5);
        reserve(source, 5);
      }
      vi.advanceTimersByTime(UPLOAD_MEASURE_MS);
      expect(await reserve("k", 5).outcome()).toBe(true);
    });
  });
});

describe("uploadSource", () => {
  it.each([
    ["192.0.2.1", "192.0.2.1"],
    ["::ffff:192.0.2.1", "192.0.2.1"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:DB8:1:0002::1", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["2001:db8::1:2:3:4:5", "2001:db8:0:1::/64"],
    ["2001:db8::1:2:3:192.0.2.1", "2001:db8:0:1::/64"],
    ["::1", "0:0:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    ["", ""],
  ])("of %s is %s", (address, source) => {
    expect(uploadSource(address)).toBe(source);
  });
});
