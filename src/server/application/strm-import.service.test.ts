import { describe, expect, it, vi } from "vitest";
import { StrmImportService } from "./strm-import.service";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

describe("obsolete movie STRM imports", () => {
  it("skips a cancelled job and does not announce a job cancelled while waiting on Jellyfin", async () => {
    const pending = new Set([2]);
    const repository = {
      getIntegration: async () => ({ configuration: { movieLibraryIds: ["streams"] } }),
      getPendingJellyfinImports: async () => [
        { id: 1, jobName: "strm-jellyfin-import:movie:42", requesterId: "user", startedAt: new Date() },
        { id: 2, jobName: "strm-jellyfin-import:movie:43", requesterId: "user", startedAt: new Date() },
      ],
      isJellyfinImportPending: async (id: number) => pending.has(id),
      completeJellyfinImport: async (id: number) => pending.delete(id),
    };
    const syncTitle = vi.fn(async () => {
      pending.delete(2);
      return true;
    });
    const notifyUser = vi.fn();
    const service = new StrmImportService(repository as never, { syncTitle } as never, { notifyUser } as never);
    await service.processPending();
    expect(syncTitle.mock.calls).toEqual([["movie", 43, ["streams"]]]);
    expect(notifyUser).not.toHaveBeenCalled();
  });

  it("persists localizable reasons without storing provider errors", async () => {
    const failJellyfinImport = vi.fn(async () => true);
    const repository = {
      getIntegration: async () => ({ configuration: {} }),
      getPendingJellyfinImports: async () => [
        { id: 1, jobName: "unknown", startedAt: new Date(0) },
        { id: 2, jobName: "strm-jellyfin-import:movie:42", startedAt: new Date(0) },
        { id: 3, jobName: "strm-jellyfin-import:movie:43", startedAt: new Date(0) },
      ],
      isJellyfinImportPending: async () => true,
      failJellyfinImport,
    };
    const syncTitle = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("provider detail"));
    await new StrmImportService(repository as never, { syncTitle } as never).processPending();
    expect(failJellyfinImport.mock.calls).toEqual([
      [1, "strm.invalidImport"],
      [2, "strm.importTimedOut"],
      [3, "strm.importFailed"],
    ]);
  });
});
