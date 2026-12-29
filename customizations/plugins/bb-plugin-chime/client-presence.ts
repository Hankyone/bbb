const REPORT_TTL_MS = 3_000;

export class ClientPresence {
  private reports = new Map<string, number>();

  report(threadId: string, now = Date.now()): void {
    this.prune(now);
    this.reports.set(threadId, now);
  }

  isVisible(threadId: string, now = Date.now()): boolean {
    this.prune(now);
    return this.reports.has(threadId);
  }

  private prune(now: number): void {
    for (const [threadId, reportedAt] of this.reports) {
      if (now - reportedAt > REPORT_TTL_MS) this.reports.delete(threadId);
    }
  }
}
