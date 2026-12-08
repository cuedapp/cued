import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db/client";
import {
  acquisitionRequests,
  aiChatUsage,
  aiConversations,
  applicationSettings,
  followEvents,
  follows,
  integrations,
  integrationSyncRuns,
  installationBootstrap,
  jobRuns,
  managedStrmMovieRemovals,
  managedStrmMovies,
  managedStrmSeries,
  mediaCollectionItems,
  mediaCollections,
  mediaItems,
  mediaLibraries,
  notificationDeliveries,
  notificationPreferences,
  recommendationRefreshStates,
  recommendations,
  userLibraryAccess,
  userMediaFeedback,
  userMediaStates,
  users,
  userTasteProfiles,
} from "@/server/db/schema";
import { backupVersion, userExportSchema, type UserExport } from "./backup-format";
export { userExportSchema } from "./backup-format";

function date(value: Date | null) {
  return value?.toISOString() ?? null;
}
function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class BackupService {
  async exportUser(userId: string): Promise<UserExport> {
    const [user] = await db
      .select({
        dateFormat: users.dateFormat,
        timeFormat: users.timeFormat,
        locale: users.locale,
        preferredOriginalLanguages: users.preferredOriginalLanguages,
      })
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw new Error("User not found");
    const feedback = await db
      .select({
        mediaType: mediaItems.kind,
        tmdbId: mediaItems.tmdbId,
        rating: userMediaFeedback.rating,
        feedback: userMediaFeedback.feedback,
        tags: userMediaFeedback.tags,
        excluded: userMediaFeedback.excluded,
      })
      .from(userMediaFeedback)
      .innerJoin(mediaItems, eq(userMediaFeedback.mediaItemId, mediaItems.id))
      .where(eq(userMediaFeedback.userId, userId));
    const userFollows = await db.select().from(follows).where(eq(follows.userId, userId));
    const [taste] = await db.select().from(userTasteProfiles).where(eq(userTasteProfiles.userId, userId));
    return {
      format: "cued-user-export",
      version: backupVersion,
      exportedAt: new Date().toISOString(),
      preferences: {
        dateFormat: user.dateFormat as "yyyy-mm-dd" | "dd-mm-yyyy" | "mm-dd-yyyy" | "dd-month-yyyy" | "month-dd-yyyy",
        timeFormat: user.timeFormat as "24h" | "12h",
        locale: user.locale as "en" | "sv" | "nl",
        ...(user.preferredOriginalLanguages ? { preferredOriginalLanguages: user.preferredOriginalLanguages } : {}),
      },
      tasteProfile: taste
        ? {
            onboardingStatus: taste.onboardingStatus,
            sourceMediaCount: taste.sourceMediaCount,
            profile: json(taste.profile),
            generatedAt: date(taste.generatedAt),
            completedAt: date(taste.completedAt),
          }
        : null,
      feedback: feedback.flatMap((entry) =>
        entry.tmdbId !== null &&
        (entry.mediaType === "movie" || entry.mediaType === "series" || entry.mediaType === "season")
          ? [
              {
                mediaType: entry.mediaType,
                tmdbId: entry.tmdbId,
                rating: entry.rating,
                feedback: entry.feedback,
                tags: entry.tags,
                excluded: entry.excluded,
              },
            ]
          : [],
      ),
      follows: userFollows.map((follow) => ({
        targetType: follow.targetType as "movie" | "series" | "person",
        tmdbId: follow.tmdbId,
        locale: follow.locale,
        title: follow.title,
        imagePath: follow.imagePath,
        releaseDate: follow.releaseDate,
        snapshot: json(follow.snapshot),
        requestState: follow.requestState,
        createdAt: follow.createdAt.toISOString(),
      })),
    };
  }

  async importUser(userId: string, input: unknown) {
    const archive = userExportSchema.parse(input);
    let importedFeedback = 0;
    let skippedFeedback = 0;
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ ...archive.preferences, updatedAt: new Date() })
        .where(eq(users.id, userId));
      if (archive.tasteProfile)
        await tx
          .insert(userTasteProfiles)
          .values({
            userId,
            onboardingStatus: archive.tasteProfile.onboardingStatus,
            sourceMediaCount: archive.tasteProfile.sourceMediaCount,
            profile: archive.tasteProfile.profile,
            generatedAt: archive.tasteProfile.generatedAt ? new Date(archive.tasteProfile.generatedAt) : null,
            completedAt: archive.tasteProfile.completedAt ? new Date(archive.tasteProfile.completedAt) : null,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: userTasteProfiles.userId,
            set: {
              onboardingStatus: archive.tasteProfile.onboardingStatus,
              sourceMediaCount: archive.tasteProfile.sourceMediaCount,
              profile: archive.tasteProfile.profile,
              generatedAt: archive.tasteProfile.generatedAt ? new Date(archive.tasteProfile.generatedAt) : null,
              completedAt: archive.tasteProfile.completedAt ? new Date(archive.tasteProfile.completedAt) : null,
              updatedAt: new Date(),
            },
          });
      for (const item of archive.feedback) {
        const [media] = await tx
          .select({ id: mediaItems.id })
          .from(mediaItems)
          .where(and(eq(mediaItems.kind, item.mediaType), eq(mediaItems.tmdbId, item.tmdbId)));
        if (!media) {
          skippedFeedback++;
          continue;
        }
        await tx
          .insert(userMediaFeedback)
          .values({
            userId,
            mediaItemId: media.id,
            rating: item.rating,
            feedback: item.feedback,
            tags: item.tags,
            excluded: item.excluded,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [userMediaFeedback.userId, userMediaFeedback.mediaItemId],
            set: {
              rating: item.rating,
              feedback: item.feedback,
              tags: item.tags,
              excluded: item.excluded,
              updatedAt: new Date(),
            },
          });
        importedFeedback++;
      }
      for (const follow of archive.follows)
        await tx
          .insert(follows)
          .values({
            userId,
            targetType: follow.targetType,
            tmdbId: follow.tmdbId,
            locale: follow.locale,
            title: follow.title,
            imagePath: follow.imagePath,
            releaseDate: follow.releaseDate,
            snapshot: follow.snapshot,
            requestState: follow.requestState,
            createdAt: new Date(follow.createdAt),
            updatedAt: new Date(),
            lastCheckedAt: null,
          })
          .onConflictDoUpdate({
            target: [follows.userId, follows.targetType, follows.tmdbId],
            set: {
              locale: follow.locale,
              title: follow.title,
              imagePath: follow.imagePath,
              releaseDate: follow.releaseDate,
              snapshot: follow.snapshot,
              requestState: follow.requestState,
              updatedAt: new Date(),
            },
          });
    });
    return { importedFeedback, skippedFeedback, importedFollows: archive.follows.length };
  }

  async exportFull() {
    const [
      applicationSettingsData,
      integrationsData,
      usersData,
      bootstrapData,
      notificationPreferencesData,
      notificationDeliveriesData,
      librariesData,
      managedStrmMovieRemovalsData,
      managedStrmMoviesData,
      managedStrmSeriesData,
      accessData,
      mediaData,
      collectionsData,
      collectionItemsData,
      feedbackData,
      tasteData,
      recommendationsData,
      refreshStatesData,
      mediaStatesData,
      syncRunsData,
      requestsData,
      followsData,
      eventsData,
      jobsData,
      aiChatUsageData,
      aiConversationsData,
    ] = await Promise.all([
      db.select().from(applicationSettings),
      db.select().from(integrations),
      db.select().from(users),
      db.select().from(installationBootstrap),
      db.select().from(notificationPreferences),
      db.select().from(notificationDeliveries),
      db.select().from(mediaLibraries),
      db.select().from(managedStrmMovieRemovals),
      db.select().from(managedStrmMovies),
      db.select().from(managedStrmSeries),
      db.select().from(userLibraryAccess),
      db.select().from(mediaItems),
      db.select().from(mediaCollections),
      db.select().from(mediaCollectionItems),
      db.select().from(userMediaFeedback),
      db.select().from(userTasteProfiles),
      db.select().from(recommendations),
      db.select().from(recommendationRefreshStates),
      db.select().from(userMediaStates),
      db.select().from(integrationSyncRuns),
      db.select().from(acquisitionRequests),
      db.select().from(follows),
      db.select().from(followEvents),
      db.select().from(jobRuns),
      db.select().from(aiChatUsage),
      db.select().from(aiConversations),
    ]);
    return {
      format: "cued-full-backup",
      version: backupVersion,
      exportedAt: new Date().toISOString(),
      data: json({
        applicationSettings: applicationSettingsData,
        integrations: integrationsData,
        users: usersData,
        installationBootstrap: bootstrapData,
        notificationPreferences: notificationPreferencesData,
        notificationDeliveries: notificationDeliveriesData,
        mediaLibraries: librariesData,
        userLibraryAccess: accessData,
        managedStrmMovieRemovals: managedStrmMovieRemovalsData,
        managedStrmMovies: managedStrmMoviesData,
        managedStrmSeries: managedStrmSeriesData,
        mediaItems: mediaData,
        mediaCollections: collectionsData,
        mediaCollectionItems: collectionItemsData,
        userMediaFeedback: feedbackData,
        userTasteProfiles: tasteData,
        recommendations: recommendationsData,
        recommendationRefreshStates: refreshStatesData,
        userMediaStates: mediaStatesData,
        integrationSyncRuns: syncRunsData,
        acquisitionRequests: requestsData,
        follows: followsData,
        followEvents: eventsData,
        jobRuns: jobsData,
        aiChatUsage: aiChatUsageData,
        aiConversations: aiConversationsData,
      }),
    };
  }

  async restoreFull(input: unknown) {
    const parsed = z
      .object({
        format: z.literal("cued-full-backup"),
        version: z.literal(backupVersion),
        exportedAt: z.string().datetime({ offset: true }),
        data: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
      })
      .parse(input);
    const data = reviveDates(parsed.data) as Record<string, Array<Record<string, unknown>>>;
    const rows = (name: string) => data[name] ?? [];
    const batches = (name: string) => chunk(rows(name), 250);
    const legacyClaimState = !rows("installationBootstrap").some(
      (state) => typeof state.firstLoginCompleted === "boolean",
    );
    await db.transaction(async (tx) => {
      const [previousBootstrap] = await tx
        .select({ firstLoginCompleted: installationBootstrap.firstLoginCompleted })
        .from(installationBootstrap)
        .where(eq(installationBootstrap.id, 1));
      await tx.execute(
        "TRUNCATE TABLE installation_bootstrap, application_settings, ai_conversations, ai_chat_usage, job_runs, follow_events, follows, acquisition_requests, integration_sync_runs, user_media_states, recommendation_refresh_states, recommendations, user_taste_profiles, user_media_feedback, media_collection_items, media_collections, user_library_access, media_items, managed_strm_movies, managed_strm_series, media_libraries, notification_deliveries, notification_preferences, sessions, user_searches, external_media_availability, metadata_cache_entries, recommendation_runs, users, integrations RESTART IDENTITY CASCADE",
      );
      for (const batch of batches("applicationSettings")) await tx.insert(applicationSettings).values(batch as never);
      for (const batch of batches("integrations")) await tx.insert(integrations).values(batch as never);
      for (const batch of batches("users")) await tx.insert(users).values(batch as never);
      for (const batch of batches("installationBootstrap"))
        await tx.insert(installationBootstrap).values(batch as never);
      for (const batch of batches("notificationPreferences"))
        await tx.insert(notificationPreferences).values(batch as never);
      for (const batch of batches("notificationDeliveries"))
        await tx.insert(notificationDeliveries).values(batch as never);
      for (const batch of batches("mediaLibraries")) await tx.insert(mediaLibraries).values(batch as never);
      for (const batch of batches("managedStrmMovieRemovals"))
        await tx.insert(managedStrmMovieRemovals).values(batch as never);
      for (const batch of batches("managedStrmMovies")) await tx.insert(managedStrmMovies).values(batch as never);
      for (const batch of batches("managedStrmSeries")) await tx.insert(managedStrmSeries).values(batch as never);
      for (const batch of batches("userLibraryAccess")) await tx.insert(userLibraryAccess).values(batch as never);
      for (const batch of batches("mediaItems")) await tx.insert(mediaItems).values(batch as never);
      for (const batch of batches("mediaCollections")) await tx.insert(mediaCollections).values(batch as never);
      for (const batch of batches("mediaCollectionItems")) await tx.insert(mediaCollectionItems).values(batch as never);
      for (const batch of batches("userMediaFeedback")) await tx.insert(userMediaFeedback).values(batch as never);
      for (const batch of batches("userTasteProfiles")) await tx.insert(userTasteProfiles).values(batch as never);
      for (const batch of batches("recommendations")) await tx.insert(recommendations).values(batch as never);
      for (const batch of batches("recommendationRefreshStates"))
        await tx.insert(recommendationRefreshStates).values(batch as never);
      for (const batch of batches("userMediaStates")) await tx.insert(userMediaStates).values(batch as never);
      for (const batch of batches("integrationSyncRuns")) await tx.insert(integrationSyncRuns).values(batch as never);
      for (const batch of batches("acquisitionRequests")) await tx.insert(acquisitionRequests).values(batch as never);
      for (const batch of batches("follows")) await tx.insert(follows).values(batch as never);
      for (const batch of batches("followEvents")) await tx.insert(followEvents).values(batch as never);
      for (const batch of batches("jobRuns")) await tx.insert(jobRuns).values(batch as never);
      for (const batch of batches("aiChatUsage")) await tx.insert(aiChatUsage).values(batch as never);
      for (const batch of batches("aiConversations")) await tx.insert(aiConversations).values(batch as never);
      if (rows("installationBootstrap").length === 0) {
        const completed = rows("integrationSyncRuns").some((run) => run.status === "completed");
        await tx.insert(installationBootstrap).values({
          id: 1,
          status: completed ? "completed" : "pending",
          phase: completed ? "ready" : "waiting",
          completedAt: completed ? new Date() : null,
        });
      }
      // Restore must not reopen a claimed destination, even for older archives
      // without the flag or after all signed-in users have been deleted.
      await tx
        .update(installationBootstrap)
        .set({
          firstLoginCompleted: sql`
            ${installationBootstrap.firstLoginCompleted}
            OR ${previousBootstrap?.firstLoginCompleted ?? false}
            OR EXISTS (SELECT 1 FROM ${users} WHERE ${users.lastLoginAt} IS NOT NULL)
            OR (${legacyClaimState} AND (
              ${installationBootstrap.status} <> 'pending'
              OR ${installationBootstrap.phase} <> 'waiting'
              OR ${installationBootstrap.userId} IS NOT NULL
              OR ${installationBootstrap.startedAt} IS NOT NULL
              OR ${installationBootstrap.completedAt} IS NOT NULL
              OR EXISTS (
                SELECT 1 FROM ${integrationSyncRuns}
                WHERE ${integrationSyncRuns.trigger} = 'login'
              )
            ))
          `,
        })
        .where(eq(installationBootstrap.id, 1));
    });
  }
}

function chunk<T>(values: T[], size: number) {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, (index + 1) * size),
  );
}

function reviveDates(value: unknown): unknown {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value))
    return new Date(value);
  if (Array.isArray(value)) return value.map(reviveDates);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, reviveDates(entry)]));
  return value;
}
