import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type {
  M3uEditorRepository,
  MovieStrmAccess as Access,
  MovieStrmRepository as MovieRepository,
  MovieStrmSource as Source,
} from "@/server/db/repositories/m3u-editor.repository";
import type { ManagedStrmMovie, ManagedStrmMovieRemoval } from "@/server/db/schema";
import { buildM3uEditorStreamUrl, movieStreamIdentity } from "@/server/integrations/m3u-editor/stream-url";
import {
  MoviePointerConflict,
  moviePointerPath,
  type MoviePointerState,
  type MovieStrmFiles,
} from "./movie-strm-files";

export interface MovieStrmManagement {
  status: "managed" | "adoptable" | "interrupted" | "unavailable";
  revision: string | null;
  currentSourceId: string | null;
  sources: Array<{ id: string; title: string; groupName: string | null }>;
}

export class MovieStrmError extends Error {
  constructor(readonly status: 403 | 409) {
    super(status === 403 ? "Movie STRM access is not allowed" : "Movie STRM operation is unavailable");
  }
}

type JellyfinRefresh = "requested" | "disabled" | "failed";
export type MovieContentAllowed = (
  userId: string,
  tmdbId: number,
  maximumAge: number,
  locale: string,
) => Promise<boolean>;
export type MovieCanonicalTitle = (tmdbId: number, locale: string) => Promise<string>;

const unavailable: MovieStrmManagement = {
  status: "unavailable",
  revision: null,
  currentSourceId: null,
  sources: [],
};

type LockedMovie = <T>(run: (movie: MovieRepository, access: Access) => Promise<T>) => Promise<T>;

type WritePlan = { revision: string } | { refresh: boolean };

export class MovieStrmService {
  constructor(
    private readonly repository: M3uEditorRepository,
    private readonly files: MovieStrmFiles,
    private readonly refreshJellyfin: () => Promise<void>,
    private readonly allowsContent: MovieContentAllowed,
    private readonly canonicalTitle: MovieCanonicalTitle,
  ) {}

  async getManagement(userId: string, tmdbId: number, locale: string): Promise<MovieStrmManagement> {
    const movie = this.repository.movieStrm(tmdbId);
    const access = await this.getAllowedAccess(movie, userId, tmdbId, true, locale);
    if (!access) return unavailable;
    const [existing, sources] = await Promise.all([
      movie.getManaged(access.integration.id),
      movie.getSources(access.integration.id),
    ]);
    if (existing) {
      if (existing.pendingWrite) {
        return { status: "interrupted", revision: existing.revision, currentSourceId: null, sources: [] };
      }
      const [file, removal] = await Promise.all([
        this.files.inspectStored(existing.relativePath),
        movie.getRemoval(access.integration.id),
      ]);
      const verified = verifyManagedFile(existing, file);
      if (!verified) return unavailable;
      const pending = pendingRemoval(removal, existing);
      if (verified.status === "missing")
        return management("managed", [], undefined, pending?.revision ?? removalRevision(existing, verified));
      const revision = removalRevision(existing, verified);
      if (pending || !sources[0] || verified.identity.scope !== sourceStream(access, sources[0])?.identity.scope)
        return management("managed", [], undefined, revision);
      return management(
        "managed",
        sources,
        sources.find(({ externalId }) => externalId === existing.externalId),
        revision,
      );
    }
    if (!sources.length) return unavailable;
    const title = await this.canonicalTitle(tmdbId, locale);
    const file = await this.files.inspect(movieDirectory(access), tmdbId, title);
    const adoptable = findAdoptable(access, file, sources);
    return adoptable ? management("adoptable", sources, adoptable.source) : unavailable;
  }

  async adopt(userId: string, tmdbId: number, locale: string) {
    const locked = await this.authorizedLock(userId, tmdbId, true, locale);
    const title = await this.canonicalTitle(tmdbId, locale);
    return locked(async (movie, access) => {
      const integrationId = access.integration.id;
      if (await movie.getManaged(integrationId)) throw new MovieStrmError(409);
      const sources = await movie.getSources(integrationId);
      if (!sources.length) throw new MovieStrmError(409);
      const file = await this.files.inspect(movieDirectory(access), tmdbId, title);
      const match = findAdoptable(access, file, sources);
      if (!match) throw new MovieStrmError(409);
      const row = {
        integrationId,
        externalId: match.source.externalId,
        relativePath: match.pointer.relativePath,
        streamFingerprint: match.fingerprint,
        requesterId: null,
        revision: randomUUID(),
        publishedIdentity: null,
        pendingWrite: null,
      };
      await movie.register(row);
      return management(
        "managed",
        sources,
        match.source,
        removalRevision(row, { status: "present", pointer: match.pointer }),
      );
    });
  }

  async changeSource(userId: string, tmdbId: number, sourceId: string, reviewedRevision: string, locale: string) {
    const locked = await this.authorizedLock(userId, tmdbId, true, locale);
    const plan = await locked<WritePlan>(async (movie, access) => {
      const integrationId = access.integration.id;
      const [existing, [source], removal] = await Promise.all([
        movie.getManaged(integrationId),
        movie.getSources(integrationId, sourceId),
        movie.getRemoval(integrationId),
      ]);
      if (!existing || !source || existing.pendingWrite || pendingRemoval(removal, existing))
        throw new MovieStrmError(409);
      const destination = sourceStream(access, source);
      if (!destination) throw new MovieStrmError(409);
      const file = await this.files.inspectStored(existing.relativePath);
      const verified = verifyManagedFile(existing, file);
      if (
        verified?.status !== "present" ||
        reviewedRevision !== removalRevision(existing, verified) ||
        verified.identity.scope !== destination.identity.scope
      )
        throw new MovieStrmError(409);
      if (
        existing.externalId === source.externalId &&
        existing.streamFingerprint === destination.identity.fingerprint
      ) {
        // A previous commit may have succeeded without an acknowledgement or a Jellyfin refresh.
        return { refresh: access.config.refreshJellyfin ?? true };
      }
      const { stagingId, identity } = await this.files.stage(existing.relativePath, destination.url);
      const revision = randomUUID();
      await movie.updateManaged(integrationId, {
        revision,
        pendingWrite: {
          kind: "switch",
          stagingId,
          identity,
          previousIdentity: verified.pointer.identity,
          externalId: source.externalId,
          streamFingerprint: destination.identity.fingerprint,
        },
      });
      return { revision };
    });
    const refresh = await this.finishWrite(locked, plan);
    return { jellyfinRefresh: await this.requestRefresh(refresh) };
  }

  async resume(userId: string, tmdbId: number, revision: string, locale: string) {
    const locked = await this.authorizedLock(userId, tmdbId, true, locale);
    const refresh = await this.finishWrite(locked, { revision });
    return { jellyfinRefresh: await this.requestRefresh(refresh) };
  }

  async remove(userId: string, tmdbId: number, revision: string, locale: string) {
    const locked = await this.authorizedLock(userId, tmdbId, true, locale);
    const refresh = await locked(async (movie, access) => {
      const integrationId = access.integration.id;
      const [existing, removal] = await Promise.all([movie.getManaged(integrationId), movie.getRemoval(integrationId)]);
      if (removal?.revision === revision) return this.finishRemoval(movie, existing, removal);
      if (!existing || existing.pendingWrite) throw new MovieStrmError(409);
      const file = await this.files.inspectStored(existing.relativePath);
      const verified = verifyManagedFile(existing, file);
      if (
        !verified ||
        (verified.status === "missing" && pendingRemoval(removal, existing)) ||
        revision !== removalRevision(existing, verified)
      )
        throw new MovieStrmError(409);
      await movie.prepareRemoval(integrationId, {
        revision,
        managedRevision: existing.revision,
        relativePath: existing.relativePath,
        refreshJellyfin: access.config.refreshJellyfin ?? true,
      });
    });
    // The confirmation is durable before unlinking, even if the final commit is lost.
    const enabled =
      refresh ??
      (await locked(async (movie, access) => {
        const integrationId = access.integration.id;
        const [existing, removal] = await Promise.all([
          movie.getManaged(integrationId),
          movie.getRemoval(integrationId),
        ]);
        if (removal?.revision !== revision) throw new MovieStrmError(409);
        return this.finishRemoval(movie, existing, removal);
      }));
    return { jellyfinRefresh: await this.requestRefresh(enabled) };
  }

  async request(userId: string, tmdbId: number, sourceId: string, canonicalTitle: string, locale: string) {
    const locked = await this.authorizedLock(userId, tmdbId, false, locale);
    const plan = await locked<WritePlan>(async (movie, access) => {
      const integrationId = access.integration.id;
      const [[source], existing] = await Promise.all([
        movie.getSources(integrationId, sourceId),
        movie.getManaged(integrationId),
      ]);
      if (!source) throw new MovieStrmError(403);
      const destination = sourceStream(access, source);
      if (!destination) throw new MovieStrmError(409);
      if (existing) {
        if (
          existing.requesterId !== userId ||
          existing.externalId !== source.externalId ||
          existing.streamFingerprint !== destination.identity.fingerprint
        )
          throw new MovieStrmError(409);
        if (existing.pendingWrite?.kind === "create") return { revision: existing.revision };
        const file = await this.files.inspectStored(existing.relativePath);
        if (existing.pendingWrite || file.status !== "present" || file.pointer.identity !== existing.publishedIdentity)
          throw new MovieStrmError(409);
        return { refresh: access.config.refreshJellyfin ?? true };
      }
      const directory = movieDirectory(access);
      if ((await this.files.inspect(directory, tmdbId, canonicalTitle)).status !== "missing") {
        throw new MovieStrmError(409);
      }
      const relativePath = moviePointerPath(directory, tmdbId, canonicalTitle);
      const { stagingId, identity } = await this.files.stage(relativePath, destination.url);
      const revision = randomUUID();
      await movie.register({
        integrationId,
        externalId: source.externalId,
        relativePath,
        streamFingerprint: destination.identity.fingerprint,
        requesterId: userId,
        revision,
        publishedIdentity: null,
        pendingWrite: { kind: "create", stagingId, identity },
      });
      return { revision };
    });
    const refresh = await this.finishWrite(locked, plan);
    return { files: 1, jellyfinRefresh: await this.requestRefresh(refresh) };
  }

  private async finishRemoval(
    movie: MovieRepository,
    existing: ManagedStrmMovie | undefined,
    removal: ManagedStrmMovieRemoval,
  ) {
    if (removal.completed) {
      // This is a receipt, not permission to remove any replacement.
      if (existing || (await this.files.inspectStored(removal.relativePath)).status !== "missing")
        throw new MovieStrmError(409);
      return removal.refreshJellyfin;
    }
    if (!existing || existing.pendingWrite || existing.revision !== removal.managedRevision)
      throw new MovieStrmError(409);
    const file = await this.files.inspectStored(removal.relativePath);
    const verified = verifyManagedFile(existing, file);
    if (!verified || (verified.status === "present" && removal.revision !== removalRevision(existing, verified)))
      throw new MovieStrmError(409);
    if (verified.status === "present") {
      try {
        await this.files.remove(verified.pointer);
      } catch (error) {
        if (error instanceof MoviePointerConflict) throw new MovieStrmError(409);
        throw error;
      }
    }
    await movie.completeRemoval(removal.integrationId);
    return removal.refreshJellyfin;
  }

  private finishWrite(locked: LockedMovie, plan: WritePlan) {
    if ("refresh" in plan) return plan.refresh;
    // The intent's transaction has committed before we touch the live path. If this
    // transaction rolls back or its acknowledgement is lost, the next call can
    // recognize only the exact file staged by the recorded operation.
    return locked(async (movie, access) => {
      const integrationId = access.integration.id;
      const existing = await movie.getManaged(integrationId);
      if (!existing || existing.revision !== plan.revision) throw new MovieStrmError(409);
      const pending = existing.pendingWrite;
      if (pending) {
        try {
          await this.files.publish(
            { relativePath: existing.relativePath, stagingId: pending.stagingId, identity: pending.identity },
            pending.kind === "switch" ? pending.previousIdentity : undefined,
          );
        } catch (error) {
          if (error instanceof MoviePointerConflict) throw new MovieStrmError(409);
          throw error;
        }
        await movie.updateManaged(integrationId, {
          pendingWrite: null,
          publishedIdentity: pending.identity,
          ...(pending.kind === "switch"
            ? { externalId: pending.externalId, streamFingerprint: pending.streamFingerprint }
            : {}),
        });
        if (pending.kind === "create" && existing.requesterId) await movie.enqueueImport(existing.requesterId);
      }
      return access.config.refreshJellyfin ?? true;
    });
  }

  private async getAllowedAccess(
    movie: MovieRepository,
    userId: string,
    tmdbId: number,
    adminOnly: boolean,
    locale: string,
  ) {
    const access = await movie.getAccess(userId, adminOnly);
    if (!access) return undefined;
    if (access.maximumAge !== null && !(await this.allowsContent(userId, tmdbId, access.maximumAge, locale)))
      return undefined;
    return access;
  }

  private async authorizedLock(
    userId: string,
    tmdbId: number,
    adminOnly: boolean,
    locale: string,
  ): Promise<LockedMovie> {
    // TMDB/rating reads run before taking a transaction connection. Recheck
    // role, mapped library permissions and the effective age limit under the lock.
    const allowed = await this.getAllowedAccess(this.repository.movieStrm(tmdbId), userId, tmdbId, adminOnly, locale);
    if (!allowed) throw new MovieStrmError(403);
    return (run) =>
      this.repository.withMovieStrmLock(tmdbId, async (movie) => {
        const fresh = await movie.getAccess(userId, adminOnly);
        if (!fresh || fresh.maximumAge !== allowed.maximumAge) throw new MovieStrmError(403);
        return run(movie, fresh);
      });
  }

  private async requestRefresh(enabled: boolean): Promise<JellyfinRefresh> {
    if (!enabled) return "disabled";
    try {
      await this.refreshJellyfin();
      return "requested";
    } catch {
      return "failed";
    }
  }
}

function movieDirectory(access: Access) {
  return access.config.movieDirectory || "movies";
}

function sourceStream(access: Access, source: Source) {
  const { playbackUsername, playlistUuid } = access.config;
  if (!playbackUsername || !playlistUuid) return undefined;
  const url = buildM3uEditorStreamUrl(
    access.integration.baseUrl,
    "movie",
    playbackUsername,
    playlistUuid,
    source.externalId,
    source.containerExtension ?? "mkv",
  );
  const identity = movieStreamIdentity(url);
  return identity ? { url, identity } : undefined;
}

function verifyManagedFile(movie: ManagedStrmMovie, file: MoviePointerState) {
  if (file.status === "missing") return { status: "missing" as const };
  if (file.status !== "present" || file.pointer.relativePath !== movie.relativePath) return undefined;
  const identity = movieStreamIdentity(file.pointer.streamUrl);
  if (!identity || identity.fingerprint !== movie.streamFingerprint) return undefined;
  return { ...file, identity };
}

function findAdoptable(access: Access, file: MoviePointerState, sources: Source[]) {
  if (file.status !== "present") return undefined;
  const identity = movieStreamIdentity(file.pointer.streamUrl);
  if (!identity) return undefined;
  let match: Source | undefined;
  for (const source of sources) {
    if (sourceStream(access, source)?.identity.fingerprint !== identity.fingerprint) continue;
    if (match) return undefined;
    match = source;
  }
  return match && { source: match, pointer: file.pointer, fingerprint: identity.fingerprint };
}

function removalRevision(
  movie: Pick<ManagedStrmMovie, "revision">,
  file: Exclude<MoviePointerState, { status: "missing" | "unsafe" }> | { status: "missing" },
) {
  return createHash("sha256")
    .update(`${movie.revision}:${file.status === "present" ? file.pointer.identity : "missing"}`)
    .digest("hex");
}

function pendingRemoval(removal: ManagedStrmMovieRemoval | undefined, movie: ManagedStrmMovie) {
  return removal?.completed === false && removal.managedRevision === movie.revision ? removal : undefined;
}

function management(
  status: "managed" | "adoptable",
  sources: Source[],
  current?: Source,
  revision: string | null = null,
): MovieStrmManagement {
  return {
    status,
    revision,
    currentSourceId: current?.id ?? null,
    sources: sources.map(({ id, title, groupName }) => ({ id, title, groupName })),
  };
}
