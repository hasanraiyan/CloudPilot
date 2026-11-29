import { readFileSync } from "node:fs";
import { z } from "zod";

const uuid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const positiveInt = z.number().int().max(Number.MAX_SAFE_INTEGER).positive();
const bytes = z.number().int().max(Number.MAX_SAFE_INTEGER).nonnegative();
const observation = z.strictObject({
  slot: z.number().int().min(1).max(8),
  containerId: z.string().regex(/^[a-f0-9]{64}$/),
  containerName: z.string().max(128),
  workspaceId: uuid,
  projectId: uuid,
  deploymentId: uuid,
  runtimeInstanceId: uuid,
  attempt: positiveInt,
  dockerStartedAt: z.string().max(40),
  assignmentIncarnation: uuid,
  collectorIncarnation: uuid,
  collectedAtMs: positiveInt,
  sequence: positiveInt,
  success: z.literal(true),
  values: z.strictObject({
    running: z.union([z.literal(0), z.literal(1)]),
    usage: bytes.optional(),
    limit: positiveInt.optional(),
    utilization: z.number().nonnegative().optional(),
  }),
});
const validObservation = (value: z.infer<typeof observation>) => {
  const { running, usage, limit, utilization } = value.values;
  const startedAt = Date.parse(value.dockerStartedAt);
  return startedAt > 0 && startedAt <= value.collectedAtMs &&
    (running === 1 || usage === undefined) &&
    utilization === (usage !== undefined && limit !== undefined && usage <= limit ? usage / limit : undefined);
};
const snapshot = z.array(observation.refine(validObservation)).max(8).refine((rows) => {
  return new Set(rows.map((row) => row.slot)).size === rows.length &&
    new Set(rows.map((row) => row.containerId)).size === rows.length &&
    new Set(rows.map((row) => row.runtimeInstanceId)).size === rows.length &&
    rows.every((row) => row.collectorIncarnation === rows[0]?.collectorIncarnation && row.sequence === rows[0]?.sequence);
});

const historicalObservation = observation.extend({ cpuNs: bytes.optional() }).refine((row) =>
  validObservation(row) && (row.cpuNs === undefined || row.values.running === 1));
const history = z.array(historicalObservation).max(120).refine((rows) =>
  rows.every((row, index) => {
    const previous = rows[index - 1];
    return !previous || (
      row.collectorIncarnation === previous.collectorIncarnation &&
      row.slot === previous.slot && row.sequence > previous.sequence &&
      row.collectedAtMs > previous.collectedAtMs
    );
  }));

export type DockerObservation = z.infer<typeof observation>;

export type HistoricalDockerObservation = z.infer<typeof historicalObservation>;

export class CollectorObservationClient {
  private readonly endpoint: string;
  private inFlight = 0;

  constructor(
    private readonly token: string,
    port = 9470,
    private readonly timeoutMs = 4000,
    private readonly fetchImpl = globalThis.fetch,
  ) {
    if (!/^[a-zA-Z0-9_-]{43,128}$/.test(token) ||
        !Number.isInteger(port) || port < 1024 || port > 65535 ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 4500) {
      throw new Error("Invalid collector connection settings");
    }
    this.endpoint = `http://127.0.0.1:${port}`;
  }

  static fromTokenFile(path: string): CollectorObservationClient {
    return new CollectorObservationClient(readFileSync(path, "utf8").trim());
  }

  async read(signal?: AbortSignal): Promise<readonly DockerObservation[] | null> {
    return this.request("/internal/docker-observations", snapshot, 16_384, signal);
  }

  async readHistory(runtimeId: string, from: number, to: number, signal?: AbortSignal): Promise<readonly HistoricalDockerObservation[] | null> {
    if (!uuid.safeParse(runtimeId).success || !Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return null;
    return this.request(`/internal/docker-history/${runtimeId}/${from}/${to}`, history, 98_304, signal);
  }

  private async request<T>(path: string, schema: z.ZodType<T>, limit: number, signal?: AbortSignal): Promise<T | null> {
    if (this.inFlight >= 2) return null;
    this.inFlight++;
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      const response = await this.fetchImpl(this.endpoint + path, {
        redirect: "error", cache: "no-store", signal: requestSignal,
        headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json" },
      });
      if (!response.ok || Number(response.headers.get("content-length")) > limit) {
        void response.body?.cancel().catch(() => undefined);
        return null;
      }
      const reader = response.body?.getReader();
      if (!reader) return null;
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let size = 0;
      let text = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) return null;
          text += decoder.decode(value, { stream: true });
        }
        requestSignal.throwIfAborted();
        const parsed = schema.safeParse(JSON.parse(text + decoder.decode()));
        return parsed.success ? parsed.data : null;
      } finally {
        void reader.cancel().catch(() => undefined);
      }
    } catch {
      return null;
    } finally {
      this.inFlight--;
    }
  }
}
