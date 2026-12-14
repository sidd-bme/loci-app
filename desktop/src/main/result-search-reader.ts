import { checkedResultPage, resultQuery, searchId, type ResultPage } from "../shared/result-search";
import { EngineWorkerClient } from "./worker-client";
import { ViewerRequestQueue } from "./viewer-request-queue";
import { WorkerOperation } from "./worker-operation";

const CANCELED = "Result search canceled.";

/** One lazily started read process. Searches never queue ahead of a stop request or an image. */
export class ResultSearchReader {
  private client: EngineWorkerClient | null = null;
  private active: { id: string; lease: WorkerOperation } | null = null;
  private idle: NodeJS.Timeout | null = null;
  private readonly queue = new ViewerRequestQueue(
    (_op, work) => (work as () => Promise<ResultPage>)(), new Set(["result-search"]),
  );

  cancel(id: unknown): void {
    if (!searchId(id)) throw new Error("Invalid result search identity.");
    if (this.active?.id === id) this.active.lease.cancel();
  }

  async read(project: string, id: unknown, query: unknown, current: () => boolean): Promise<ResultPage> {
    if (!searchId(id)) throw new Error("Invalid result search identity.");
    resultQuery(query);
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.active?.lease.cancel();
    const lease = new WorkerOperation("loci-result-search-", CANCELED);
    const assertCurrent = () => {
      lease.check();
      if (!current() || this.active?.lease !== lease) throw new Error(CANCELED);
    };
    this.active = { id, lease };
    try {
      return await this.queue.request<ResultPage>("result-search", async () => {
        assertCurrent();
        const reader = this.client ??= new EngineWorkerClient(128 * 1024);
        const response = await lease.run(marker => reader.request("research_result_search",
          { project, request: query, _cancel_marker: marker }, 0));
        assertCurrent();
        return checkedResultPage(response, query);
      });
    } finally {
      if (this.active?.lease === lease) {
        this.active = null;
        this.idle = setTimeout(() => this.reset(), 20_000);
        this.idle.unref?.();
      }
    }
  }

  reset(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.active?.lease.cancel();
    this.active = null;
    this.queue.cancelPending(new Error(CANCELED));
    this.client?.forceDispose();
    this.client = null;
  }
}
