import { mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  M3uEditorRepository,
  MovieStrmAccess,
  MovieStrmSource,
} from "@/server/db/repositories/m3u-editor.repository";
import type { ManagedStrmMovie, ManagedStrmMovieRemoval } from "@/server/db/schema";
import { MovieStrmService } from "./movie-strm.service";
import { StrmFileService } from "./strm-file.service";

vi.mock("server-only", () => ({}));

const roots = new Set<string>();
const baseUrl = "https://tv.example/proxy/m3u";
const playlistUuid = "8e437978-0102-41a7-b20e-48f2fecb36dd";
const movieRoot = "shared/movies";
const original = { id: "local-a", externalId: "upstream-a", title: "First", groupName: "HD", containerExtension: null };
const alternate = {
  id: "local-b",
  externalId: "upstream-b",
  title: "Second",
  groupName: null,
  containerExtension: "mp4",
};
const absent = { status: "unavailable", revision: null, currentSourceId: null, sources: [] };
const locale = "sv";

async function temporaryRoot() {
  const root = await mkdtemp(path.join(tmpdir(), "cued-movie-strm-"));
  roots.add(root);
  return root;
}

afterEach(async () => {
  await Promise.all([...roots].map((root) => rm(root, { recursive: true, force: true })));
  roots.clear();
});

async function fixture() {
  const root = await temporaryRoot();
  const files = new StrmFileService(root);
  const config = { movieDirectory: movieRoot, playbackUsername: "viewer", playlistUuid, refreshJellyfin: true };
  const access = {
    integration: { id: "integration", baseUrl },
    maximumAge: null,
    config,
  } as unknown as MovieStrmAccess;
  const managed = new Map<number, ManagedStrmMovie>();
  const removals = new Map<number, ManagedStrmMovieRemoval>();
  const pending = new Map<number, string>();
  const catalogues = new Map<number, MovieStrmSource[]>([
    [42, [original, alternate]],
    [43, [{ ...alternate, id: "other-movie" }]],
  ]);
  const queue = new Map<number, Promise<unknown>>();
  type Transaction = {
    managed: ManagedStrmMovie | undefined;
    pending: string | undefined;
    removal: ManagedStrmMovieRemoval | undefined;
  };
  const movieStrm = (tmdbId: number, tx?: Transaction) => ({
    getAccess: async (userId: string, adminOnly: boolean) =>
      userId === "admin" || userId === "second-admin" || (!adminOnly && userId === "viewer") ? access : undefined,
    getManaged: async () => (tx ? tx.managed : managed.get(tmdbId)),
    getSources: async (_integrationId: string, selected?: string) =>
      (catalogues.get(tmdbId) ?? []).filter(({ id }) => selected === undefined || id === selected),
    register: async (movie: Omit<ManagedStrmMovie, "tmdbId">) => void (tx!.managed = { ...movie, tmdbId }),
    updateManaged: async (_integrationId: string, fields: Partial<ManagedStrmMovie>) => {
      tx!.managed = { ...tx!.managed!, ...fields };
    },
    enqueueImport: async (requesterId: string) => void (tx!.pending = requesterId),
    getRemoval: async () => (tx ? tx.removal : removals.get(tmdbId)),
    prepareRemoval: async (
      integrationId: string,
      removal: Omit<ManagedStrmMovieRemoval, "integrationId" | "tmdbId" | "completed">,
    ) => {
      tx!.removal = { ...removal, integrationId, tmdbId, completed: false };
    },
    completeRemoval: async () => {
      tx!.removal = { ...tx!.removal!, completed: true };
      tx!.managed = undefined;
      tx!.pending = undefined;
    },
  });
  let fault: { remaining: number; committed: boolean } | undefined;
  const failCommit = (phase: number, committed: boolean) => {
    fault = { remaining: phase, committed };
  };
  const repository = {
    movieStrm,
    withMovieStrmLock<T>(tmdbId: number, work: (movie: ReturnType<typeof movieStrm>) => Promise<T>) {
      const transact = async () => {
        const draft = { managed: managed.get(tmdbId), pending: pending.get(tmdbId), removal: removals.get(tmdbId) };
        const result = await work(movieStrm(tmdbId, draft));
        const failure = fault && --fault.remaining === 0 ? fault : undefined;
        if (!failure || failure.committed) {
          if (draft.managed) managed.set(tmdbId, draft.managed);
          else managed.delete(tmdbId);
          if (draft.pending) pending.set(tmdbId, draft.pending);
          else pending.delete(tmdbId);
          if (draft.removal) removals.set(tmdbId, draft.removal);
        }
        if (failure) {
          fault = undefined;
          throw new Error("Connection lost at commit");
        }
        return result;
      };
      const running = (queue.get(tmdbId) ?? Promise.resolve()).then(transact, transact);
      queue.set(tmdbId, running);
      return running;
    },
  } as unknown as M3uEditorRepository;
  const refresh = vi.fn(async () => undefined);
  const allowsContent = vi.fn(async () => true);
  const canonicalTitle = vi.fn(async () => "Original movie title");
  const restart = () => new MovieStrmService(repository, files.movies, refresh, allowsContent, canonicalTitle);
  const service = restart();
  const seed = async (name: string, value: string) => {
    const folder = `${name} [tmdbid-42]`;
    const pointer = path.join(root, movieRoot, folder, `${folder}.strm`);
    await mkdir(path.dirname(pointer), { recursive: true });
    await writeFile(pointer, value);
    return pointer;
  };
  return {
    root,
    files,
    service,
    config,
    access,
    managed,
    pending,
    catalogues,
    refresh,
    allowsContent,
    canonicalTitle,
    seed,
    failCommit,
    restart,
  };
}

const oldStream = `${baseUrl}/movie/old-viewer/${playlistUuid}/${original.externalId}.mkv`;

describe("movie STRM management", () => {
  it("tracks the first request and prevents concurrent creation with different names or sources", async () => {
    const { service, managed, pending, root } = await fixture();
    const results = await Promise.allSettled([
      service.request("viewer", 42, original.id, "A", locale),
      service.request("viewer", 42, alternate.id, "B", locale),
    ]);
    const successes = results.filter((result) => result.status === "fulfilled");
    expect(successes).toEqual([{ status: "fulfilled", value: { files: 1, jellyfinRefresh: "requested" } }]);
    const saved = managed.get(42)!;
    expect(saved).toMatchObject({ requesterId: "viewer", externalId: original.externalId });
    expect(saved.streamFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(await readFile(path.join(root, saved.relativePath), "utf8")).toBe(
      `${oldStream.replace("old-viewer", "viewer")}\n`,
    );
    expect(pending.get(42)).toBe("viewer");
    expect(await service.getManagement("admin", 42, locale)).toMatchObject({
      status: "managed",
      currentSourceId: original.id,
    });
  });

  it("explicitly adopts the single prefixed pointer without guessing its requester and switches on the same path", async () => {
    const { service, managed, pending, seed, catalogues, refresh } = await fixture();
    const file = await seed("Legacy name", `${oldStream}\r\n`);
    const sources = [
      { id: original.id, title: original.title, groupName: original.groupName },
      { id: alternate.id, title: alternate.title, groupName: alternate.groupName },
    ];
    expect(await service.getManagement("admin", 42, locale)).toEqual({
      status: "adoptable",
      revision: null,
      currentSourceId: original.id,
      sources,
    });
    await expect(service.request("viewer", 42, original.id, "Duplicate", locale)).rejects.toMatchObject({
      status: 409,
    });
    const adopted = await service.adopt("admin", 42, locale);
    expect(adopted).toEqual({
      status: "managed",
      revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      currentSourceId: original.id,
      sources,
    });
    const record = managed.get(42)!;
    expect(record.requesterId).toBeNull();
    expect(await readFile(file, "utf8")).toBe(`${oldStream}\r\n`);
    expect(pending.has(42)).toBe(false);
    expect(refresh).not.toHaveBeenCalled();

    catalogues.set(42, [{ ...original, id: "refreshed-row" }, alternate]);
    expect(await service.getManagement("admin", 42, locale)).toMatchObject({ currentSourceId: "refreshed-row" });
    await expect(service.changeSource("admin", 42, "other-movie", adopted.revision!, locale)).rejects.toMatchObject({
      status: 409,
    });
    expect(await service.changeSource("admin", 42, alternate.id, adopted.revision!, locale)).toEqual({
      jellyfinRefresh: "requested",
    });
    await expect(service.changeSource("admin", 42, original.id, adopted.revision!, locale)).rejects.toMatchObject({
      status: 409,
    });
    expect(await readFile(file, "utf8")).toBe(`${baseUrl}/movie/viewer/${playlistUuid}/${alternate.externalId}.mp4\n`);
    expect(managed.get(42)).toMatchObject({ relativePath: record.relativePath, externalId: alternate.externalId });
  });

  it("revalidates role, mapped library access and content limits for changes", async () => {
    const { service, seed, managed, access, allowsContent } = await fixture();
    const file = await seed("Access", `${oldStream}\n`);
    expect(await service.getManagement("viewer", 42, locale)).toEqual(absent);
    await expect(service.adopt("viewer", 42, locale)).rejects.toMatchObject({ status: 403 });
    await expect(service.adopt("no-mapped-library", 42, locale)).rejects.toMatchObject({ status: 403 });
    const adopted = await service.adopt("admin", 42, locale);
    await expect(service.changeSource("viewer", 42, alternate.id, adopted.revision!, locale)).rejects.toMatchObject({
      status: 403,
    });
    access.maximumAge = 12;
    allowsContent.mockResolvedValue(false);
    expect(await service.getManagement("admin", 42, locale)).toEqual(absent);
    await expect(service.remove("admin", 42, adopted.revision!, locale)).rejects.toMatchObject({ status: 403 });
    expect(allowsContent).toHaveBeenLastCalledWith("admin", 42, 12, locale);
    expect(managed.has(42)).toBe(true);
    expect(await readFile(file, "utf8")).toBe(`${oldStream}\n`);
  });

  it("removes a verified pointer even when its catalogue source disappeared, keeping the downloaded file and cancelling import", async () => {
    const { service, managed, pending, root, catalogues, config } = await fixture();
    await service.request("viewer", 42, original.id, "Downloaded", locale);
    const pointer = path.join(root, managed.get(42)!.relativePath);
    const copy = path.join(path.dirname(pointer), "Downloaded.mkv");
    await writeFile(copy, "downloaded bytes");
    config.refreshJellyfin = false;
    catalogues.delete(42);
    const management = await service.getManagement("admin", 42, locale);
    expect(management).toEqual({ ...absent, status: "managed", revision: expect.any(String) });
    expect(await service.remove("admin", 42, management.revision!, locale)).toEqual({ jellyfinRefresh: "disabled" });
    await expect(readFile(pointer)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(copy, "utf8")).toBe("downloaded bytes");
    expect(managed.has(42)).toBe(false);
    expect(pending.has(42)).toBe(false);
  });

  it("reconciles an already missing pointer and distinguishes a failed refresh", async () => {
    const { service, managed, pending, refresh, root } = await fixture();
    await service.request("viewer", 42, original.id, "Lost", locale);
    await unlink(path.join(root, managed.get(42)!.relativePath));
    const management = await service.getManagement("admin", 42, locale);
    expect(management).toEqual({ ...absent, status: "managed", revision: expect.any(String) });
    refresh.mockRejectedValueOnce(new Error("unreachable"));
    expect(await service.remove("admin", 42, management.revision!, locale)).toEqual({ jellyfinRefresh: "failed" });
    expect(managed.has(42)).toBe(false);
    expect(pending.has(42)).toBe(false);
  });

  it("does not switch a verified pointer to a different configured playlist", async () => {
    const { service, seed, config } = await fixture();
    const pointer = await seed("Old playlist", oldStream);
    const adopted = await service.adopt("admin", 42, locale);
    config.playlistUuid = "other-playlist";
    expect(await service.getManagement("admin", 42, locale)).toEqual({
      ...absent,
      status: "managed",
      revision: adopted.revision,
    });
    await expect(service.changeSource("admin", 42, alternate.id, adopted.revision!, locale)).rejects.toMatchObject({
      status: 409,
    });
    expect(await readFile(pointer, "utf8")).toBe(oldStream);
    await service.remove("admin", 42, adopted.revision!, locale);
    await expect(readFile(pointer)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([
    oldStream.replace("/proxy/m3u/", "/proxy/other/"),
    oldStream.replace("tv.example", "foreign.example"),
    oldStream.replace(playlistUuid, "other-playlist"),
    oldStream.replace(original.externalId, "not-in-catalogue"),
    `${oldStream}\n${oldStream}`,
  ])("rejects foreign or multipart pointers and never overwrites them via creation", async (value) => {
    const { service, seed } = await fixture();
    const file = await seed("Untracked", value);
    expect(await service.getManagement("admin", 42, locale)).toEqual(absent);
    await expect(service.adopt("admin", 42, locale)).rejects.toMatchObject({ status: 409 });
    await expect(service.request("viewer", 42, alternate.id, "New name", locale)).rejects.toMatchObject({
      status: 409,
    });
    expect(await readFile(file, "utf8")).toBe(value);
  });

  it("refuses ambiguous adoption, then manages only the recorded path and rejects a different stream there", async () => {
    const { service, seed } = await fixture();
    const first = await seed("One", oldStream);
    const duplicate = await seed("Two", oldStream);
    expect(await service.getManagement("admin", 42, locale)).toEqual(absent);
    await expect(service.adopt("admin", 42, locale)).rejects.toMatchObject({ status: 409 });
    await unlink(duplicate);
    const adopted = await service.adopt("admin", 42, locale);
    await writeFile(duplicate, oldStream);
    const changed = oldStream.replace("upstream-a.mkv", "upstream-b.mp4");
    await writeFile(first, changed);
    expect(await service.getManagement("admin", 42, locale)).toEqual(absent);
    await expect(service.remove("admin", 42, adopted.revision!, locale)).rejects.toMatchObject({ status: 409 });
    await expect(service.changeSource("admin", 42, alternate.id, adopted.revision!, locale)).rejects.toMatchObject({
      status: 409,
    });
    expect(await readFile(first, "utf8")).toBe(changed);
    expect(await readFile(duplicate, "utf8")).toBe(oldStream);
  });

  it("continues to manage an equivalent copied pointer after a playback username rewrite", async () => {
    const { service, seed, files, config } = await fixture();
    const file = await seed("Portable", oldStream);
    const adopted = await service.adopt("admin", 42, locale);
    config.playbackUsername = "new viewer";
    const legacy = path.join(path.dirname(file), "another.strm");
    await writeFile(legacy, oldStream);
    await files.rewritePlaybackUsername({
      directories: [movieRoot],
      baseUrl,
      playlistUuid,
      playbackUsername: config.playbackUsername,
    });
    expect(await readFile(legacy, "utf8")).toBe(`${oldStream.replace("old-viewer", "new%20viewer")}\n`);
    const copied = `${file}.copy`;
    await writeFile(copied, await readFile(file));
    await rename(copied, file);
    const copiedManagement = await service.getManagement("admin", 42, locale);
    expect(copiedManagement).toMatchObject({ status: "managed", currentSourceId: original.id });
    await expect(service.remove("admin", 42, adopted.revision!, locale)).rejects.toMatchObject({ status: 409 });
    await service.remove("admin", 42, copiedManagement.revision!, locale);
    expect(await readFile(legacy, "utf8")).toContain("new%20viewer");
  });

  it("never changes an external symlink target replacing a registered pointer", async () => {
    const { service, seed } = await fixture();
    const file = await seed("Symlink", oldStream);
    const adopted = await service.adopt("admin", 42, locale);
    const outside = path.join(await temporaryRoot(), "another.strm");
    await writeFile(outside, oldStream);
    await unlink(file);
    await symlink(outside, file);
    expect(await service.getManagement("admin", 42, locale)).toEqual(absent);
    await expect(service.remove("admin", 42, adopted.revision!, locale)).rejects.toMatchObject({ status: 409 });
    await expect(service.changeSource("admin", 42, alternate.id, adopted.revision!, locale)).rejects.toMatchObject({
      status: 409,
    });
    expect(await readFile(outside, "utf8")).toBe(oldStream);
  });

  it("uses the recorded target after the movie directory changes", async () => {
    const { service, root, managed, config } = await fixture();
    await service.request("viewer", 42, original.id, "Old root", locale);
    const oldPath = managed.get(42)!.relativePath;
    config.movieDirectory = "new/movies";
    const before = await service.getManagement("admin", 42, locale);
    await service.changeSource("admin", 42, alternate.id, before.revision!, locale);
    const current = await service.getManagement("admin", 42, locale);
    expect(current).toMatchObject({ status: "managed", currentSourceId: alternate.id });
    expect(managed.get(42)!.relativePath).toBe(oldPath);
    await service.remove("admin", 42, current.revision!, locale);
    await expect(readFile(path.join(root, oldPath))).rejects.toMatchObject({ code: "ENOENT" });
    await service.request("viewer", 42, original.id, "New root", locale);
    expect(managed.get(42)!.relativePath).toMatch(/^new\/movies\//);
  });

  it("rejects a stale confirmation after a different admin recreates the exact same pointer", async () => {
    const { service, root, managed, refresh } = await fixture();
    await service.request("viewer", 42, original.id, "Same movie", locale);
    const before = await service.getManagement("admin", 42, locale);
    const originalRecord = managed.get(42)!;
    const pointer = path.join(root, originalRecord.relativePath);
    const bytes = await readFile(pointer, "utf8");
    await service.remove("second-admin", 42, before.revision!, locale);
    await service.request("viewer", 42, original.id, "Same movie", locale);
    expect(managed.get(42)).toMatchObject({
      relativePath: originalRecord.relativePath,
      streamFingerprint: originalRecord.streamFingerprint,
    });
    refresh.mockClear();
    await expect(service.remove("admin", 42, before.revision!, locale)).rejects.toMatchObject({ status: 409 });
    expect(await readFile(pointer, "utf8")).toBe(bytes);
    expect(refresh).not.toHaveBeenCalled();
    const replacement = await service.getManagement("admin", 42, locale);
    expect(replacement.revision).not.toBe(before.revision);
    await service.remove("admin", 42, replacement.revision!, locale);
    await expect(readFile(pointer)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([false, true])("retries removal after final commit loss (committed=%s)", async (committed) => {
    const { service, root, managed, pending, config, failCommit, restart, refresh } = await fixture();
    await service.request("viewer", 42, original.id, "Lost removal", locale);
    const { revision } = await service.getManagement("admin", 42, locale);
    const pointer = path.join(root, managed.get(42)!.relativePath);
    refresh.mockClear();
    failCommit(2, committed);
    await expect(service.remove("admin", 42, revision!, locale)).rejects.toThrow("at commit");
    await expect(readFile(pointer)).rejects.toMatchObject({ code: "ENOENT" });
    expect(managed.has(42)).toBe(!committed);
    expect(pending.has(42)).toBe(!committed);
    expect(refresh).not.toHaveBeenCalled();

    const recovered = restart();
    expect(await recovered.getManagement("second-admin", 42, locale)).toEqual(
      committed ? absent : { ...absent, status: "managed", revision },
    );
    await expect(recovered.remove("viewer", 42, revision!, locale)).rejects.toMatchObject({ status: 403 });
    await expect(recovered.remove("admin", 42, "f".repeat(64), locale)).rejects.toMatchObject({ status: 409 });
    config.refreshJellyfin = false;
    expect(await recovered.remove("second-admin", 42, revision!, locale)).toEqual({ jellyfinRefresh: "requested" });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(managed.has(42)).toBe(false);
    expect(pending.has(42)).toBe(false);
  });

  it("does not unlink before the removal intent commits and blocks switching a prepared removal", async () => {
    const { service, seed, failCommit, restart, refresh } = await fixture();
    const file = await seed("Prepared removal", oldStream);
    const { revision } = await service.adopt("admin", 42, locale);
    failCommit(1, true);
    await expect(service.remove("admin", 42, revision!, locale)).rejects.toThrow("at commit");
    expect(await readFile(file, "utf8")).toBe(oldStream);
    expect(refresh).not.toHaveBeenCalled();

    const recovered = restart();
    expect(await recovered.getManagement("admin", 42, locale)).toEqual({ ...absent, status: "managed", revision });
    await expect(recovered.changeSource("admin", 42, alternate.id, revision!, locale)).rejects.toMatchObject({
      status: 409,
    });
    await expect(recovered.resume("admin", 42, revision!, locale)).rejects.toMatchObject({ status: 409 });
    expect(await recovered.remove("admin", 42, revision!, locale)).toEqual({ jellyfinRefresh: "requested" });
    await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([false, true])(
    "refuses an identical external replacement on removal retry (committed=%s)",
    async (committed) => {
      const { service, seed, failCommit, restart, refresh } = await fixture();
      const file = await seed("Replaced removal", oldStream);
      const { revision } = await service.adopt("admin", 42, locale);
      const replacement = `${file}.replacement`;
      await writeFile(replacement, oldStream);
      failCommit(2, committed);
      await expect(service.remove("admin", 42, revision!, locale)).rejects.toThrow("at commit");
      await rename(replacement, file);

      const recovered = restart();
      await expect(recovered.remove("admin", 42, revision!, locale)).rejects.toMatchObject({ status: 409 });
      expect(await readFile(file, "utf8")).toBe(oldStream);
      expect(refresh).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])("recovers a create after final commit loss (committed=%s)", async (committed) => {
    const { root, service, managed, pending, failCommit, restart, refresh } = await fixture();
    failCommit(2, committed);
    await expect(service.request("viewer", 42, original.id, "Interrupted", locale)).rejects.toThrow("at commit");
    const recorded = managed.get(42)!;
    const pointer = path.join(root, recorded.relativePath);
    const stream = `${oldStream.replace("old-viewer", "viewer")}\n`;
    expect(await readFile(pointer, "utf8")).toBe(stream);
    expect(pending.has(42)).toBe(committed);
    expect(refresh).not.toHaveBeenCalled();

    const recovered = restart();
    expect(await recovered.request("viewer", 42, original.id, "Different title on retry", locale)).toEqual({
      files: 1,
      jellyfinRefresh: "requested",
    });
    expect(managed.get(42)).toMatchObject({ relativePath: recorded.relativePath, pendingWrite: null });
    expect(await readFile(pointer, "utf8")).toBe(stream);
    expect(pending.get(42)).toBe("viewer");
    expect(await recovered.getManagement("admin", 42, locale)).toMatchObject({
      status: "managed",
      currentSourceId: original.id,
    });
  });

  it("does not publish the live target until the intent commit is acknowledged", async () => {
    const { root, service, managed, failCommit, restart } = await fixture();
    failCommit(1, true);
    await expect(service.request("viewer", 42, original.id, "Preparing", locale)).rejects.toThrow("at commit");
    const pointer = path.join(root, managed.get(42)!.relativePath);
    await expect(readFile(pointer)).rejects.toMatchObject({ code: "ENOENT" });
    const restarted = restart();
    const interrupted = await restarted.getManagement("second-admin", 42, locale);
    expect(interrupted.status).toBe("interrupted");
    await expect(restarted.resume("viewer", 42, interrupted.revision!, locale)).rejects.toMatchObject({ status: 403 });
    await restarted.resume("second-admin", 42, interrupted.revision!, locale);
    expect(await readFile(pointer, "utf8")).toBe(`${oldStream.replace("old-viewer", "viewer")}\n`);
  });

  it.each([false, true])("recovers a switch after final commit loss (committed=%s)", async (committed) => {
    const { service, seed, managed, failCommit, restart, refresh } = await fixture();
    const pointer = await seed("Interrupted switch", oldStream);
    const adopted = await service.adopt("admin", 42, locale);
    failCommit(2, committed);
    await expect(service.changeSource("admin", 42, alternate.id, adopted.revision!, locale)).rejects.toThrow(
      "at commit",
    );
    const stream = `${baseUrl}/movie/viewer/${playlistUuid}/${alternate.externalId}.mp4\n`;
    expect(await readFile(pointer, "utf8")).toBe(stream);
    expect(managed.get(42)!.externalId).toBe(committed ? alternate.externalId : original.externalId);
    expect(refresh).not.toHaveBeenCalled();

    const recovered = restart();
    await expect(recovered.remove("admin", 42, adopted.revision!, locale)).rejects.toMatchObject({ status: 409 });
    const observed = await recovered.getManagement("admin", 42, locale);
    if (observed.status === "interrupted") {
      expect(await recovered.resume("admin", 42, observed.revision!, locale)).toEqual({ jellyfinRefresh: "requested" });
    } else {
      expect(await recovered.changeSource("admin", 42, alternate.id, observed.revision!, locale)).toEqual({
        jellyfinRefresh: "requested",
      });
    }
    expect(await recovered.getManagement("admin", 42, locale)).toMatchObject({
      status: "managed",
      currentSourceId: alternate.id,
      revision: expect.any(String),
    });
    expect(managed.get(42)).toMatchObject({ externalId: alternate.externalId, pendingWrite: null });
    expect(await readFile(pointer, "utf8")).toBe(stream);
  });

  it.each(["create", "switch"] as const)(
    "never completes an interrupted %s with an unrelated, identical file",
    async (kind) => {
      const { root, service, seed, managed, pending, failCommit, restart } = await fixture();
      let revision = "";
      if (kind === "switch") {
        await seed("Other writer", oldStream);
        revision = (await service.adopt("admin", 42, locale)).revision!;
      }
      const run = (instance: MovieStrmService) =>
        kind === "switch"
          ? instance.changeSource("admin", 42, alternate.id, revision, locale)
          : instance.request("viewer", 42, original.id, "Other writer", locale);
      failCommit(2, false);
      await expect(run(service)).rejects.toThrow("at commit");
      const pointer = path.join(root, managed.get(42)!.relativePath);
      const originalBytes = await readFile(pointer, "utf8");
      await writeFile(`${pointer}.foreign`, originalBytes);
      await rename(`${pointer}.foreign`, pointer);

      await expect(run(restart())).rejects.toMatchObject({ status: 409 });
      expect(managed.get(42)!.pendingWrite?.kind).toBe(kind);
      expect(pending.has(42)).toBe(false);
      expect(await readFile(pointer, "utf8")).toBe(originalBytes);
    },
  );
});
