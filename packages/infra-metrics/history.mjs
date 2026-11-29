const RETENTION_MS = 20 * 60_000;
const MAX_PER_SLOT = 120;
const REQUEST = /^\/internal\/docker-history\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/(\d{13})\/(\d{13})$/;

/** Process-local history. Only the verified, periodic observer supplies rows. */
export function createObservationHistory(observe, clock = Date.now) {
  const slots = new Map();
  let timer;
  let inFlight;
  let stopped = false;

  function sample() {
    if (stopped || inFlight) return inFlight;
    inFlight = Promise.resolve().then(observe).then((rows) => {
      if (stopped) return;
      const now = clock();
      for (const row of rows) {
        if (!(row.slot >= 1 && row.slot <= 8 && Number.isInteger(row.slot)) ||
            row.collectedAtMs > now || row.collectedAtMs < now - RETENTION_MS) continue;
        const retained = slots.get(row.slot) ?? [];
        const last = retained.at(-1);
        if (last && (row.sequence <= last.sequence || row.collectedAtMs <= last.collectedAtMs)) continue;
        retained.push(row);
        while (retained.length > MAX_PER_SLOT || retained[0].collectedAtMs < now - RETENTION_MS) retained.shift();
        slots.set(row.slot, retained);
      }
    }).catch(() => {}).finally(() => { inFlight = undefined; });
    return inFlight;
  }

  function read(path) {
    const match = REQUEST.exec(path);
    if (!match) return undefined;
    const [, runtimeId, start, end] = match;
    const from = Number(start);
    const to = Number(end);
    const now = clock();
    if (to < from || to > now || to - from > RETENTION_MS) return undefined;
    const rows = [];
    for (const retained of slots.values()) {
      for (const row of retained) {
        if (row.runtimeInstanceId === runtimeId && row.collectedAtMs >= Math.max(from, now - RETENTION_MS) &&
            row.collectedAtMs <= to) rows.push(row);
      }
    }
    if (rows.length > MAX_PER_SLOT) return undefined;
    return rows;
  }

  return {
    read, sample,
    start() {
      if (timer || stopped) return;
      void sample();
      timer = setInterval(() => void sample(), 10_000);
      timer.unref();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await inFlight;
    },
  };
}
