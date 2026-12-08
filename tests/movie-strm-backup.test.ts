import { getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BackupService } from "@/server/application/backup.service";
import type { ManagedStrmMovie, ManagedStrmMovieRemoval } from "@/server/db/schema";

const database = vi.hoisted(() => ({ select: vi.fn(), transaction: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ db: database }));

const registered: ManagedStrmMovie = {
  integrationId: "b575f3b4-9b12-48b4-86a3-bd2240bef213",
  tmdbId: 42,
  externalId: "provider-42",
  requesterId: null,
  relativePath: "movies/Movie [tmdbid-42]/Movie [tmdbid-42].strm",
  streamFingerprint: "a".repeat(64),
  revision: "29d5aea0-f3de-4e16-a383-16bcdcccaf0f",
  publishedIdentity: "b".repeat(64),
  pendingWrite: {
    kind: "switch",
    stagingId: "02258be9-8c3c-422d-813e-d62108b7ed35",
    identity: "c".repeat(64),
    previousIdentity: "b".repeat(64),
    externalId: "provider-alternate",
    streamFingerprint: "d".repeat(64),
  },
};

const removed: ManagedStrmMovieRemoval = {
  integrationId: registered.integrationId,
  tmdbId: 43,
  revision: "e".repeat(64),
  managedRevision: "6868fa52-38d9-4ecf-8629-34d772ab2503",
  relativePath: "movies/Removed [tmdbid-43]/Removed [tmdbid-43].strm",
  refreshJellyfin: true,
  completed: true,
};

const restored = new Map<string, unknown[]>();
beforeEach(() => {
  restored.clear();
  database.select.mockImplementation(() => ({
    from: async (table: PgTable) => {
      const name = getTableName(table);
      if (name === "managed_strm_movies") return [registered];
      if (name === "managed_strm_movie_removals") return [removed];
      return [];
    },
  }));
  database.transaction.mockImplementation(async (run) =>
    run({
      select: () => ({ from: () => ({ where: async () => [] }) }),
      insert: (table: PgTable) => ({
        values: async (rows: object | object[]) =>
          restored.set(getTableName(table), Array.isArray(rows) ? rows : [rows]),
      }),
      execute: async () => undefined,
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    }),
  );
});

describe("full backups of managed movie pointers", () => {
  it("round-trips the registry revision, pending write and removal receipt without storing playback data", async () => {
    const service = new BackupService();
    const backup = await service.exportFull();
    expect(backup.data.managedStrmMovies).toEqual([registered]);
    expect(backup.data.managedStrmMovieRemovals).toEqual([removed]);
    await service.restoreFull(JSON.parse(JSON.stringify(backup)));
    expect(restored.get("managed_strm_movies")).toEqual([registered]);
    expect(restored.get("managed_strm_movie_removals")).toEqual([removed]);
  });

  it("accepts a legacy archive without a movie registry", async () => {
    const service = new BackupService();
    const integration = { id: registered.integrationId, provider: "m3u-editor", baseUrl: "https://provider.test" };
    await service.restoreFull({
      format: "cued-full-backup",
      version: 1,
      exportedAt: "2026-09-10T12:00:00.000Z",
      data: { integrations: [integration] },
    });
    expect(restored.get("integrations")).toEqual([integration]);
    expect(restored.get("managed_strm_movies")).toBeUndefined();
    expect(restored.get("managed_strm_movie_removals")).toBeUndefined();
  });
});
