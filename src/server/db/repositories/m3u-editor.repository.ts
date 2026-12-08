import "server-only";
import { removedBeforeImport } from "@/lib/strm-import";
import { and, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import { db } from "@/server/db/client";
import {
  externalMediaAvailability,
  integrations,
  jobRuns,
  managedStrmMovieRemovals,
  managedStrmMovies,
  managedStrmSeries,
  mediaLibraries,
  userLibraryAccess,
  users,
} from "@/server/db/schema";
import type {
  Integration,
  ManagedStrmEpisode,
  ManagedStrmMovie,
  ManagedStrmMovieRemoval,
  ManagedStrmSeries,
} from "@/server/db/schema";
import type { M3uEditorTitle } from "@/server/integrations/m3u-editor/provider";

export interface M3uEditorConfiguration extends Record<string, unknown> {
  username: string;
  playbackUsername: string;
  playlistUuid: string;
  playlists: Array<{ uuid: string; name: string }>;
  movieLibraryIds: string[];
  seriesLibraryIds: string[];
  movieDirectory: string;
  seriesDirectory: string;
  refreshPlaylist: boolean;
  refreshJellyfin: boolean;
  syncIntervalMinutes: number;
  strmSeriesUpdateMode: "manual" | "automatic";
}
export type AvailabilityRunSummary = Record<string, number> & {
  addedMovies: number;
  removedMovies: number;
  addedSeries: number;
  removedSeries: number;
};
export class M3uEditorRepository {
  getIntegration() {
    return db.query.integrations.findFirst({ where: eq(integrations.provider, "m3u-editor") });
  }

  movieStrm(tmdbId: number) {
    return new MovieStrmRepository(tmdbId, db);
  }

  withMovieStrmLock<T>(tmdbId: number, work: (movie: MovieStrmRepository) => Promise<T>) {
    return db.transaction(async (tx) => {
      // The lock spans route bundles and processes sharing the installation.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cued.movie-strm'), ${tmdbId}::int)`);
      return work(new MovieStrmRepository(tmdbId, tx, true));
    });
  }
  getActiveAvailabilityRun() {
    return db.query.jobRuns.findFirst({
      where: and(eq(jobRuns.jobName, "m3u-editor-availability-sync"), eq(jobRuns.status, "running")),
      orderBy: desc(jobRuns.startedAt),
    });
  }
  getRecentAvailabilityRuns(limit = 8) {
    return db
      .select({
        id: jobRuns.id,
        status: jobRuns.status,
        startedAt: jobRuns.startedAt,
        finishedAt: jobRuns.finishedAt,
        error: jobRuns.error,
        details: jobRuns.details,
      })
      .from(jobRuns)
      .where(eq(jobRuns.jobName, "m3u-editor-availability-sync"))
      .orderBy(desc(jobRuns.startedAt))
      .limit(limit)
      .then((rows) => rows.map((row) => ({ ...row, details: row.details as AvailabilityRunSummary | null })));
  }
  async startAvailabilityRun() {
    const [run] = await db
      .insert(jobRuns)
      .values({ jobName: "m3u-editor-availability-sync", status: "running" })
      .returning();
    return run!;
  }
  completeAvailabilityRun(id: number, details: AvailabilityRunSummary) {
    return db
      .update(jobRuns)
      .set({ status: "completed", finishedAt: new Date(), error: null, details })
      .where(eq(jobRuns.id, id));
  }
  failAvailabilityRun(id: number, error: string) {
    return db
      .update(jobRuns)
      .set({ status: "failed", finishedAt: new Date(), error: error.slice(0, 1_000) })
      .where(eq(jobRuns.id, id));
  }
  getLibraries() {
    return db
      .select({ id: mediaLibraries.id, name: mediaLibraries.name, collectionType: mediaLibraries.collectionType })
      .from(mediaLibraries)
      .where(eq(mediaLibraries.selected, true));
  }
  async getAvailableTitleName(type: "movie" | "series", tmdbId: number) {
    const integration = await this.getIntegration();
    if (!integration) return undefined;
    const [title] = await db
      .select({ title: externalMediaAvailability.title })
      .from(externalMediaAvailability)
      .where(
        and(
          eq(externalMediaAvailability.integrationId, integration.id),
          eq(externalMediaAvailability.mediaType, type),
          eq(externalMediaAvailability.tmdbId, tmdbId),
        ),
      )
      .limit(1);
    return title?.title;
  }
  listManagedSeries(): Promise<ManagedStrmSeries[]> {
    return db
      .select({
        series: managedStrmSeries,
      })
      .from(managedStrmSeries)
      .innerJoin(integrations, eq(managedStrmSeries.integrationId, integrations.id))
      .where(eq(integrations.provider, "m3u-editor"))
      .orderBy(managedStrmSeries.title)
      .then((rows) => rows.map(({ series }) => series));
  }
  async getManagedSeries(tmdbId: number): Promise<ManagedStrmSeries | undefined> {
    const [row] = await db
      .select({ series: managedStrmSeries })
      .from(managedStrmSeries)
      .innerJoin(integrations, eq(managedStrmSeries.integrationId, integrations.id))
      .where(and(eq(integrations.provider, "m3u-editor"), eq(managedStrmSeries.tmdbId, tmdbId)))
      .limit(1);
    return row?.series;
  }
  async saveManagedSeries(input: {
    integrationId: string;
    tmdbId: number;
    playlistUuid: string;
    externalId: string;
    secondaryExternalId: string | null;
    title: string;
    relativeDirectory: string;
    requesterId: string | null;
    writtenEpisodes: ManagedStrmEpisode[];
    availableEpisodes: ManagedStrmEpisode[];
    lastCheckedAt: Date | null;
    lastSyncedAt: Date | null;
    lastError: string | null;
  }): Promise<ManagedStrmSeries> {
    const [row] = await db
      .insert(managedStrmSeries)
      .values(input)
      .onConflictDoUpdate({
        target: [managedStrmSeries.integrationId, managedStrmSeries.tmdbId],
        set: { ...input, updatedAt: new Date() },
      })
      .returning();
    return row!;
  }
  async updateManagedSeries(
    id: string,
    patch: Partial<
      Pick<
        ManagedStrmSeries,
        | "writtenEpisodes"
        | "availableEpisodes"
        | "lastCheckedAt"
        | "lastSyncedAt"
        | "lastError"
        | "secondaryExternalId"
        | "externalId"
        | "title"
        | "relativeDirectory"
      >
    >,
  ): Promise<ManagedStrmSeries | undefined> {
    const [row] = await db
      .update(managedStrmSeries)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(managedStrmSeries.id, id))
      .returning();
    return row;
  }
  listSeriesSources(): Promise<Array<{ tmdbId: number; externalId: string; title: string; groupName: string | null }>> {
    return db
      .selectDistinct({
        tmdbId: externalMediaAvailability.tmdbId,
        externalId: externalMediaAvailability.externalId,
        title: externalMediaAvailability.title,
        groupName: externalMediaAvailability.groupName,
      })
      .from(externalMediaAvailability)
      .innerJoin(integrations, eq(externalMediaAvailability.integrationId, integrations.id))
      .where(and(eq(integrations.provider, "m3u-editor"), eq(externalMediaAvailability.mediaType, "series")))
      .orderBy(externalMediaAvailability.tmdbId, externalMediaAvailability.title);
  }
  async save(
    input: {
      baseUrl: string;
      encryptedPassword: string;
      encryptedApiToken: string;
      configuration: M3uEditorConfiguration;
    },
    rewritePlaybackPointers: (trackedPaths: ReadonlyMap<string, string | null>) => Promise<void>,
  ) {
    return db.transaction(async (tx) => {
      // Movie mutations take FOR SHARE on this same row. Keep the write lock
      // until the filesystem rewrite finishes, using only this transaction.
      const [previous] = await tx
        .select()
        .from(integrations)
        .where(eq(integrations.provider, "m3u-editor"))
        .for("update");
      const now = new Date();
      const connection = {
        baseUrl: input.baseUrl,
        encryptedApiKey: input.encryptedPassword,
        encryptedApiToken: input.encryptedApiToken,
        configuration: input.configuration,
        lastCheckedAt: now,
        updatedAt: now,
      };
      const [row] = await tx
        .insert(integrations)
        .values({ ...connection, provider: "m3u-editor", serverName: "M3U Editor", status: "healthy" })
        .onConflictDoUpdate({
          target: integrations.provider,
          set: { ...connection, status: "healthy", lastError: null, consecutiveFailures: 0, failureStartedAt: null },
        })
        .returning();
      if (previous && !sameCatalogue(previous, connection)) {
        await tx.delete(externalMediaAvailability).where(eq(externalMediaAvailability.integrationId, previous.id));
      }
      const saved = row!;
      const movies = await tx
        .select({
          relativePath: managedStrmMovies.relativePath,
          streamFingerprint: managedStrmMovies.streamFingerprint,
          busy: sql<boolean>`${managedStrmMovies.pendingWrite} is not null or ${managedStrmMovieRemovals.tmdbId} is not null`,
        })
        .from(managedStrmMovies)
        .leftJoin(
          managedStrmMovieRemovals,
          and(
            eq(managedStrmMovieRemovals.integrationId, managedStrmMovies.integrationId),
            eq(managedStrmMovieRemovals.tmdbId, managedStrmMovies.tmdbId),
            eq(managedStrmMovieRemovals.managedRevision, managedStrmMovies.revision),
            eq(managedStrmMovieRemovals.completed, false),
          ),
        )
        .where(eq(managedStrmMovies.integrationId, saved.id));
      const trackedPaths = new Map<string, string | null>();
      // Active intents pin the exact file identity. Null shields their paths
      // from both the direct rewrite and the legacy directory walk.
      for (const movie of movies) trackedPaths.set(movie.relativePath, movie.busy ? null : movie.streamFingerprint);
      await rewritePlaybackPointers(trackedPaths);
      return saved;
    });
  }
  async setHealth(id: string, status: "healthy" | "degraded", error?: string) {
    const now = new Date();
    await db
      .update(integrations)
      .set(
        status === "healthy"
          ? {
              status,
              lastCheckedAt: now,
              lastError: null,
              consecutiveFailures: 0,
              failureStartedAt: null,
              updatedAt: now,
            }
          : {
              status,
              lastCheckedAt: now,
              lastError: error ?? null,
              consecutiveFailures: sql`${integrations.consecutiveFailures} + 1`,
              failureStartedAt: sql`coalesce(${integrations.failureStartedAt}, ${now.toISOString()})`,
              updatedAt: now,
            },
      )
      .where(eq(integrations.id, id));
  }
  async setSyncInterval(id: string, minutes: number) {
    await db
      .update(integrations)
      .set({
        configuration: sql`${integrations.configuration} || ${JSON.stringify({ syncIntervalMinutes: minutes })}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(integrations.id, id));
  }
  async replaceAvailability(expected: Integration, titles: M3uEditorTitle[]): Promise<AvailabilityRunSummary> {
    return db.transaction(async (tx) => {
      const integrationId = expected.id;
      const [current] = await tx.select().from(integrations).where(eq(integrations.id, integrationId)).for("update");
      if (!current || !sameCatalogue(current, expected)) throw new Error("M3U Editor settings changed during refresh");
      const existing = await tx
        .select({ mediaType: externalMediaAvailability.mediaType, externalId: externalMediaAvailability.externalId })
        .from(externalMediaAvailability)
        .where(eq(externalMediaAvailability.integrationId, integrationId));
      const incoming = new Map(titles.map((title) => [`${title.type}:${title.externalId}`, title]));
      const existingKeys = new Set(existing.map((title) => `${title.mediaType}:${title.externalId}`));
      const summary: AvailabilityRunSummary = {
        addedMovies: 0,
        removedMovies: 0,
        addedSeries: 0,
        removedSeries: 0,
      };
      for (const [key, title] of incoming) {
        if (!existingKeys.has(key)) {
          if (title.type === "movie") summary.addedMovies++;
          else summary.addedSeries++;
        }
      }
      for (const title of existing) {
        if (!incoming.has(`${title.mediaType}:${title.externalId}`)) {
          if (title.mediaType === "movie") summary.removedMovies++;
          else summary.removedSeries++;
        }
      }
      await tx.delete(externalMediaAvailability).where(eq(externalMediaAvailability.integrationId, integrationId));
      const batchSize = 500;
      const uniqueTitles = [...incoming.values()];
      for (let offset = 0; offset < uniqueTitles.length; offset += batchSize) {
        const batch = uniqueTitles.slice(offset, offset + batchSize);
        await tx
          .insert(externalMediaAvailability)
          .values(
            batch.map((title) => ({
              integrationId,
              mediaType: title.type,
              tmdbId: title.tmdbId,
              externalId: title.externalId,
              title: title.title,
              groupName: title.groupName,
              containerExtension: title.containerExtension,
            })),
          )
          .onConflictDoNothing();
      }
      return summary;
    });
  }
  async getStrmTitles(userId: string, titles: Array<{ id: number; type: "movie" | "series" }>) {
    const offers = new Set<string>();
    const managed = new Set<string>();
    const empty = { offers, managed, canManageMovies: false };
    if (!titles.length) return empty;
    const integration = await this.getIntegration();
    if (!integration) return empty;
    const config = integration.configuration as unknown as M3uEditorConfiguration;
    const libraryIds = [...new Set([...(config.movieLibraryIds ?? []), ...(config.seriesLibraryIds ?? [])])];
    if (!libraryIds.length) return empty;
    const accessRows = await db
      .select({
        libraryId: userLibraryAccess.libraryId,
        selected: mediaLibraries.selected,
        role: users.role,
        disabled: users.disabled,
        accessEnabled: users.accessEnabled,
      })
      .from(userLibraryAccess)
      .innerJoin(users, eq(users.id, userLibraryAccess.userId))
      .innerJoin(mediaLibraries, eq(mediaLibraries.id, userLibraryAccess.libraryId))
      .where(
        and(
          eq(userLibraryAccess.userId, userId),
          eq(userLibraryAccess.accessible, true),
          inArray(userLibraryAccess.libraryId, libraryIds),
        ),
      );
    const movieAccess = accessRows.find(
      (row) => row.selected && row.accessEnabled && !row.disabled && config.movieLibraryIds?.includes(row.libraryId),
    );
    const movieIds = movieAccess ? titles.filter((item) => item.type === "movie").map((item) => item.id) : [];
    const seriesIds = accessRows.some((row) => config.seriesLibraryIds?.includes(row.libraryId))
      ? titles.filter((item) => item.type === "series").map((item) => item.id)
      : [];
    if (!movieIds.length && !seriesIds.length) return empty;
    const scope = or(
      movieIds.length
        ? and(eq(externalMediaAvailability.mediaType, "movie"), inArray(externalMediaAvailability.tmdbId, movieIds))
        : undefined,
      seriesIds.length
        ? and(eq(externalMediaAvailability.mediaType, "series"), inArray(externalMediaAvailability.tmdbId, seriesIds))
        : undefined,
    );
    const [availableRows, managedRows] = await Promise.all([
      db
        .selectDistinct({ type: externalMediaAvailability.mediaType, tmdbId: externalMediaAvailability.tmdbId })
        .from(externalMediaAvailability)
        .where(and(eq(externalMediaAvailability.integrationId, integration.id), scope)),
      movieIds.length
        ? db
            .select({ tmdbId: managedStrmMovies.tmdbId })
            .from(managedStrmMovies)
            .where(
              and(
                eq(managedStrmMovies.integrationId, integration.id),
                inArray(managedStrmMovies.tmdbId, movieIds),
                sql`(${managedStrmMovies.pendingWrite}->>'kind') IS DISTINCT FROM 'create'`,
              ),
            )
        : [],
    ]);
    for (const row of availableRows) offers.add(`${row.type}:${row.tmdbId}`);
    for (const row of managedRows) managed.add(`movie:${row.tmdbId}`);
    return { offers, managed, canManageMovies: movieAccess?.role === "admin" };
  }
  counts(integrationId: string) {
    return db
      .select({ type: externalMediaAvailability.mediaType, count: sql<number>`count(*)::int` })
      .from(externalMediaAvailability)
      .where(eq(externalMediaAvailability.integrationId, integrationId))
      .groupBy(externalMediaAvailability.mediaType);
  }
  async getSources(userId: string, type: "movie" | "series", tmdbId: number) {
    const context = await this.getAccessContext(userId, type);
    if (!context) return [];
    return db
      .select({
        id: externalMediaAvailability.id,
        title: externalMediaAvailability.title,
        groupName: externalMediaAvailability.groupName,
      })
      .from(externalMediaAvailability)
      .where(
        and(
          eq(externalMediaAvailability.integrationId, context.integration.id),
          eq(externalMediaAvailability.mediaType, type),
          eq(externalMediaAvailability.tmdbId, tmdbId),
        ),
      )
      .orderBy(externalMediaAvailability.groupName, externalMediaAvailability.title);
  }
  async getRequestTarget(userId: string, type: "movie" | "series", tmdbId: number, sourceId?: string) {
    const context = await this.getAccessContext(userId, type);
    if (!context) return undefined;
    const conditions = [
      eq(externalMediaAvailability.integrationId, context.integration.id),
      eq(externalMediaAvailability.mediaType, type),
      eq(externalMediaAvailability.tmdbId, tmdbId),
    ];
    if (sourceId) conditions.push(eq(externalMediaAvailability.id, sourceId));
    const [title] = await db
      .select()
      .from(externalMediaAvailability)
      .where(and(...conditions))
      .limit(1);
    return title ? { ...context, title } : undefined;
  }
  async getAccessibleMappedLibraries(userId: string) {
    const integration = await this.getIntegration();
    if (!integration) return { movie: new Set<string>(), series: new Set<string>() };
    const config = integration.configuration as unknown as M3uEditorConfiguration;
    const all = [...new Set([...(config.movieLibraryIds ?? []), ...(config.seriesLibraryIds ?? [])])];
    if (!all.length) return { movie: new Set<string>(), series: new Set<string>() };
    const rows = await db
      .select({ id: userLibraryAccess.libraryId })
      .from(userLibraryAccess)
      .where(
        and(
          eq(userLibraryAccess.userId, userId),
          eq(userLibraryAccess.accessible, true),
          inArray(userLibraryAccess.libraryId, all),
        ),
      );
    const accessible = new Set(rows.map((row) => row.id));
    return {
      movie: new Set((config.movieLibraryIds ?? []).filter((id) => accessible.has(id))),
      series: new Set((config.seriesLibraryIds ?? []).filter((id) => accessible.has(id))),
    };
  }
  async enqueueJellyfinImport(requesterId: string, type: "movie" | "series", tmdbId: number) {
    const jobName = importJobName(type, tmdbId);
    try {
      const existing = await db.query.jobRuns.findFirst({
        where: and(eq(jobRuns.jobName, jobName), eq(jobRuns.status, "pending")),
      });
      if (!existing) await db.insert(jobRuns).values({ jobName, status: "pending", requesterId });
    } catch (error) {
      // Keep STRM requests functional while an older installation is waiting
      // for the requester_id migration to be applied.
      if (!isMissingRequesterColumn(error)) throw error;
      const existing = await db
        .select({ id: jobRuns.id })
        .from(jobRuns)
        .where(and(eq(jobRuns.jobName, jobName), eq(jobRuns.status, "pending")))
        .limit(1);
      if (!existing.length) {
        await db.execute(sql`insert into ${jobRuns} (job_name, status) values (${jobName}, ${"pending"})`);
      }
    }
  }
  getPendingJellyfinImports() {
    return db.query.jobRuns.findMany({
      where: and(like(jobRuns.jobName, "strm-jellyfin-import:%"), eq(jobRuns.status, "pending")),
      orderBy: (job, { asc }) => asc(job.startedAt),
      limit: 5,
    });
  }
  getStrmJellyfinImports() {
    return this.getStrmJellyfinImportsWithRequester().catch(async (error) => {
      if (!isMissingRequesterColumn(error)) throw error;
      return db
        .select({
          id: jobRuns.id,
          jobName: jobRuns.jobName,
          status: jobRuns.status,
          startedAt: jobRuns.startedAt,
          finishedAt: jobRuns.finishedAt,
          error: jobRuns.error,
          requesterId: sql<string | null>`null`,
          requesterName: sql<string | null>`null`,
          requesterAvatarTag: sql<string | null>`null`,
        })
        .from(jobRuns)
        .where(like(jobRuns.jobName, "strm-jellyfin-import:%"))
        .orderBy(desc(jobRuns.startedAt))
        .limit(100);
    });
  }
  private getStrmJellyfinImportsWithRequester() {
    return db
      .select({
        id: jobRuns.id,
        jobName: jobRuns.jobName,
        status: jobRuns.status,
        startedAt: jobRuns.startedAt,
        finishedAt: jobRuns.finishedAt,
        error: jobRuns.error,
        requesterId: jobRuns.requesterId,
        requesterName: users.displayName,
        requesterAvatarTag: users.primaryImageTag,
      })
      .from(jobRuns)
      .leftJoin(users, eq(jobRuns.requesterId, users.id))
      .where(like(jobRuns.jobName, "strm-jellyfin-import:%"))
      .orderBy(desc(jobRuns.startedAt))
      .limit(100);
  }
  async getPendingTitles(titles: Array<{ id: number; type: "movie" | "series" }>) {
    if (!titles.length) return new Set<string>();
    const names = titles.map((title) => importJobName(title.type, title.id));
    const rows = await db
      .select({ jobName: jobRuns.jobName })
      .from(jobRuns)
      .where(and(eq(jobRuns.status, "pending"), inArray(jobRuns.jobName, names)));
    return new Set(rows.map((row) => row.jobName.replace("strm-jellyfin-import:", "")));
  }
  async isJellyfinImportPending(id: number) {
    const [job] = await db
      .select({ id: jobRuns.id })
      .from(jobRuns)
      .where(and(eq(jobRuns.id, id), eq(jobRuns.status, "pending")));
    return Boolean(job);
  }
  completeJellyfinImport(id: number) {
    return db
      .update(jobRuns)
      .set({ status: "completed", finishedAt: new Date(), error: null })
      .where(and(eq(jobRuns.id, id), eq(jobRuns.status, "pending")))
      .returning({ id: jobRuns.id })
      .then(([job]) => Boolean(job));
  }
  failJellyfinImport(id: number, error: string) {
    return db
      .update(jobRuns)
      .set({ status: "failed", finishedAt: new Date(), error: error.slice(0, 1_000) })
      .where(and(eq(jobRuns.id, id), eq(jobRuns.status, "pending")))
      .returning({ id: jobRuns.id })
      .then(([job]) => Boolean(job));
  }
  private async getAccessContext(userId: string, type: "movie" | "series") {
    const integration = await this.getIntegration();
    if (!integration) return undefined;
    const config = integration.configuration as unknown as M3uEditorConfiguration;
    const allowedLibraries = type === "movie" ? config.movieLibraryIds : config.seriesLibraryIds;
    if (!allowedLibraries?.length) return undefined;
    const [access] = await db
      .select({ id: userLibraryAccess.id })
      .from(userLibraryAccess)
      .where(
        and(
          eq(userLibraryAccess.userId, userId),
          eq(userLibraryAccess.accessible, true),
          inArray(userLibraryAccess.libraryId, allowedLibraries),
        ),
      )
      .limit(1);
    return access ? { integration, config } : undefined;
  }
}

type MovieDatabase = Pick<typeof db, "delete" | "insert" | "select" | "update" | "query">;
export interface MovieStrmAccess {
  integration: Integration;
  config: M3uEditorConfiguration;
  maximumAge: number | null;
}

export interface MovieStrmSource {
  id: string;
  externalId: string;
  title: string;
  groupName: string | null;
  containerExtension: string | null;
}

export class MovieStrmRepository {
  constructor(
    private readonly tmdbId: number,
    private readonly database: MovieDatabase,
    private readonly locked = false,
  ) {}

  async getAccess(userId: string, adminOnly: boolean): Promise<MovieStrmAccess | undefined> {
    const lookup = this.database.select().from(integrations).where(eq(integrations.provider, "m3u-editor")).limit(1);
    const [integration] = await (this.locked ? lookup.for("share") : lookup);
    if (!integration) return undefined;
    const config = integration.configuration as unknown as M3uEditorConfiguration;
    if (!config.movieLibraryIds?.length) return undefined;
    const [user] = await this.database
      .select({ maximumAge: users.maximumContentRatingAge })
      .from(userLibraryAccess)
      .innerJoin(users, eq(users.id, userLibraryAccess.userId))
      .innerJoin(mediaLibraries, eq(mediaLibraries.id, userLibraryAccess.libraryId))
      .where(
        and(
          eq(users.id, userId),
          eq(users.disabled, false),
          eq(users.accessEnabled, true),
          adminOnly ? eq(users.role, "admin") : undefined,
          eq(userLibraryAccess.accessible, true),
          eq(mediaLibraries.selected, true),
          inArray(mediaLibraries.id, config.movieLibraryIds),
        ),
      )
      .limit(1);
    return user ? { integration, config, maximumAge: user.maximumAge } : undefined;
  }

  async getManaged(integrationId: string): Promise<ManagedStrmMovie | undefined> {
    const [row] = await this.database.select().from(managedStrmMovies).where(this.managedKey(integrationId));
    return row;
  }

  getSources(integrationId: string, sourceId?: string): Promise<MovieStrmSource[]> {
    return this.database
      .select({
        id: externalMediaAvailability.id,
        externalId: externalMediaAvailability.externalId,
        title: externalMediaAvailability.title,
        groupName: externalMediaAvailability.groupName,
        containerExtension: externalMediaAvailability.containerExtension,
      })
      .from(externalMediaAvailability)
      .where(
        and(
          eq(externalMediaAvailability.integrationId, integrationId),
          eq(externalMediaAvailability.mediaType, "movie"),
          eq(externalMediaAvailability.tmdbId, this.tmdbId),
          sourceId === undefined ? undefined : eq(externalMediaAvailability.id, sourceId),
        ),
      )
      .orderBy(externalMediaAvailability.groupName, externalMediaAvailability.title);
  }

  async register(movie: Omit<ManagedStrmMovie, "tmdbId">) {
    await this.database.insert(managedStrmMovies).values({ ...movie, tmdbId: this.tmdbId });
  }

  async updateManaged(
    integrationId: string,
    changes: Partial<
      Pick<ManagedStrmMovie, "externalId" | "streamFingerprint" | "revision" | "publishedIdentity" | "pendingWrite">
    >,
  ) {
    await this.database.update(managedStrmMovies).set(changes).where(this.managedKey(integrationId));
  }

  async enqueueImport(requesterId: string) {
    const jobName = importJobName("movie", this.tmdbId);
    const pending = await this.database.query.jobRuns.findFirst({
      where: and(eq(jobRuns.jobName, jobName), eq(jobRuns.status, "pending")),
    });
    if (!pending) await this.database.insert(jobRuns).values({ jobName, requesterId, status: "pending" });
  }

  async getRemoval(integrationId: string): Promise<ManagedStrmMovieRemoval | undefined> {
    const [row] = await this.database.select().from(managedStrmMovieRemovals).where(this.removalKey(integrationId));
    return row;
  }

  async prepareRemoval(
    integrationId: string,
    removal: Pick<ManagedStrmMovieRemoval, "revision" | "managedRevision" | "relativePath" | "refreshJellyfin">,
  ) {
    const values = { ...removal, completed: false };
    await this.database
      .insert(managedStrmMovieRemovals)
      .values({ ...values, integrationId, tmdbId: this.tmdbId })
      .onConflictDoUpdate({
        target: [managedStrmMovieRemovals.integrationId, managedStrmMovieRemovals.tmdbId],
        set: values,
      });
  }

  async completeRemoval(integrationId: string) {
    await this.database.update(managedStrmMovieRemovals).set({ completed: true }).where(this.removalKey(integrationId));
    await this.database.delete(managedStrmMovies).where(this.managedKey(integrationId));
    await this.database
      .update(jobRuns)
      .set({ status: "failed", finishedAt: new Date(), error: removedBeforeImport })
      .where(and(eq(jobRuns.jobName, importJobName("movie", this.tmdbId)), eq(jobRuns.status, "pending")));
  }

  private removalKey(integrationId: string) {
    return and(
      eq(managedStrmMovieRemovals.integrationId, integrationId),
      eq(managedStrmMovieRemovals.tmdbId, this.tmdbId),
    );
  }

  private managedKey(integrationId: string) {
    return and(eq(managedStrmMovies.integrationId, integrationId), eq(managedStrmMovies.tmdbId, this.tmdbId));
  }
}

type CatalogueConnection = Pick<Integration, "baseUrl" | "encryptedApiKey" | "configuration">;

function sameCatalogue(a: CatalogueConnection, b: CatalogueConnection) {
  return (
    a.baseUrl === b.baseUrl &&
    a.encryptedApiKey === b.encryptedApiKey &&
    a.configuration.username === b.configuration.username &&
    a.configuration.playlistUuid === b.configuration.playlistUuid
  );
}

function isMissingRequesterColumn(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    (("code" in error && error.code === "42703") ||
      ("message" in error && typeof error.message === "string" && error.message.includes("requester_id")))
  );
}
export const m3uEditorRepository = new M3uEditorRepository();
function importJobName(type: "movie" | "series", tmdbId: number) {
  return `strm-jellyfin-import:${type}:${tmdbId}`;
}
