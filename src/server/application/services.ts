import "server-only";
import { isContentRatingRestricted } from "@/lib/content-rating";
import { sql } from "@/server/db/client";
import { AppInfoService } from "./app-info.service";
import { HealthService } from "./health.service";
import { AuthService } from "./auth.service";
import { JellyfinIntegrationService } from "./jellyfin-integration.service";
import { MediaSyncService } from "./media-sync.service";
import { SeriesProgressService } from "./series-progress.service";
import { UserDirectoryService } from "./user-directory.service";
import { TmdbIntegrationService } from "./tmdb-integration.service";
import { TmdbMetadataService } from "./tmdb-metadata.service";
import { authRepository } from "@/server/db/repositories/auth.repository";
import { jellyfinRepository } from "@/server/db/repositories/jellyfin.repository";
import { mediaSyncRepository } from "@/server/db/repositories/media-sync.repository";
import { tmdbRepository } from "@/server/db/repositories/tmdb.repository";
import { getSecretEncryption } from "@/server/security/secrets";
import { TmdbClient } from "@/server/integrations/tmdb/client";
import { TasteService } from "./taste.service";
import { tasteRepository } from "@/server/db/repositories/taste.repository";
import { UserPreferencesService } from "./user-preferences.service";
import { userPreferencesRepository } from "@/server/db/repositories/user-preferences.repository";
import { RecommendationService } from "./recommendation.service";
import { recommendationRepository } from "@/server/db/repositories/recommendation.repository";
import { aiRepository } from "@/server/db/repositories/ai.repository";
import { AiIntegrationService } from "./ai-integration.service";
import { AiEnhancementService } from "./ai-enhancement.service";
import { OpenAiClient } from "@/server/integrations/ai/openai-client";
import { OpenRouterClient } from "@/server/integrations/ai/openrouter-client";
import { ArrRepository } from "@/server/db/repositories/arr.repository";
import { ArrClient } from "@/server/integrations/arr/client";
import { ArrIntegrationService } from "./arr-integration.service";
import { acquisitionRepository } from "@/server/db/repositories/acquisition.repository";
import { AcquisitionService } from "./acquisition.service";
import { followRepository } from "@/server/db/repositories/follow.repository";
import { FollowService } from "./follow.service";
import { notificationRepository } from "@/server/db/repositories/notification.repository";
import { NotificationService } from "./notification.service";
import { NtfyClient } from "@/server/integrations/notifications/ntfy-client";
import { m3uEditorRepository } from "@/server/db/repositories/m3u-editor.repository";
import { M3uEditorClient } from "@/server/integrations/m3u-editor/client";
import { M3uEditorIntegrationService } from "./m3u-editor-integration.service";
import { StrmFileService } from "./strm-file.service";
import { StrmImportService } from "./strm-import.service";
import { ActivityService } from "./activity.service";
import { activityRepository } from "@/server/db/repositories/activity.repository";
import { env } from "@/env";
import { BackupService } from "./backup.service";
import { appVersion } from "./app-version";
import { operationalRepository } from "@/server/db/repositories/operational.repository";
import { ReleaseService } from "./release.service";
import { OperationalService } from "./operational.service";
import { inAppNotificationRepository } from "@/server/db/repositories/in-app-notification.repository";
import { InAppNotificationService } from "./in-app-notification.service";
import { libraryRepository } from "@/server/db/repositories/library.repository";
import { LibraryService } from "./library.service";
import { mediaRatingRepository } from "@/server/db/repositories/media-rating.repository";
import { MediaRatingService } from "./media-rating.service";
import { JobActivityRepository } from "@/server/db/repositories/job-activity.repository";
import { JobActivityService } from "./job-activity.service";
import { visibilityRepository } from "@/server/db/repositories/visibility.repository";
import { VisibilityService } from "./visibility.service";
import { watchingNowRepository } from "@/server/db/repositories/watching-now.repository";
import { WatchingNowService } from "./watching-now.service";
import { collectionRepository } from "@/server/db/repositories/collection.repository";
import { CollectionService } from "./collection.service";
import { AiConversationService } from "./ai-conversation.service";
import { AppStatusService } from "./app-status.service";
import { bootstrapRepository } from "@/server/db/repositories/bootstrap.repository";
import { BootstrapService } from "./bootstrap.service";

let encryption: ReturnType<typeof getSecretEncryption> | undefined;
try {
  encryption = getSecretEncryption();
} catch {
  encryption = undefined;
}

export const appInfoService = new AppInfoService();
export const healthService = new HealthService(
  async () => {
    await sql`select 1`;
  },
  appVersion,
  Boolean(encryption),
);

export const jellyfinIntegrationService = new JellyfinIntegrationService(jellyfinRepository, encryption);
export const authService = encryption ? new AuthService(authRepository, jellyfinRepository, encryption) : undefined;
export const seriesProgressService = new SeriesProgressService(mediaSyncRepository);
export const userDirectoryService = new UserDirectoryService(jellyfinRepository, mediaSyncRepository);
const tmdbClient = new TmdbClient();
export const tmdbIntegrationService = new TmdbIntegrationService(tmdbRepository, encryption, tmdbClient);
const strmRoot = env.NODE_ENV === "production" ? "/strm" : "./data/strm";
export const m3uEditorIntegrationService: M3uEditorIntegrationService = new M3uEditorIntegrationService(
  m3uEditorRepository,
  encryption,
  new M3uEditorClient(),
  new StrmFileService(strmRoot),
  () => jellyfinIntegrationService.refreshLibrary(),
  async (userId, tmdbId, maximumAge, locale) => {
    const { rating } = await tmdbMetadataService.getRatedTitle(userId, "movie", tmdbId, locale);
    return !isContentRatingRestricted(rating?.age, maximumAge);
  },
  async (tmdbId, locale) => (await tmdbMetadataService.getTitleMetadata("movie", tmdbId, locale)).originalTitle,
);
export const inAppNotificationService = new InAppNotificationService(
  inAppNotificationRepository,
  notificationRepository,
);
export const tmdbMetadataService: TmdbMetadataService = new TmdbMetadataService(
  tmdbRepository,
  tmdbIntegrationService,
  tmdbClient,
  m3uEditorIntegrationService,
);
export const tasteService = new TasteService(tasteRepository);
export const userPreferencesService = new UserPreferencesService(userPreferencesRepository);
const openRouterClient = new OpenRouterClient(fetch, (usage) => aiRepository.recordUsage("openrouter", usage));
const trackedOpenAiClient = new OpenAiClient(fetch, (usage) => aiRepository.recordUsage("openai", usage));
export const aiIntegrationService = new AiIntegrationService(aiRepository, encryption, {
  openai: trackedOpenAiClient,
  openrouter: openRouterClient,
});
export const aiEnhancementService = new AiEnhancementService(aiRepository, aiIntegrationService);
export const recommendationService = new RecommendationService(
  recommendationRepository,
  tmdbRepository,
  tmdbMetadataService,
  aiEnhancementService,
  inAppNotificationService,
  async () => {
    const state = await bootstrapRepository.get();
    return state.status === "completed" || (state.status === "running" && state.phase === "recommendations");
  },
);
export const aiConversationService = new AiConversationService(
  aiRepository,
  aiIntegrationService,
  recommendationService,
  tmdbMetadataService,
  tmdbRepository,
);
export const radarrIntegrationService = new ArrIntegrationService(
  new ArrRepository("radarr"),
  encryption,
  new ArrClient("radarr"),
);
export const sonarrIntegrationService = new ArrIntegrationService(
  new ArrRepository("sonarr"),
  encryption,
  new ArrClient("sonarr"),
);
export const acquisitionService = new AcquisitionService(
  acquisitionRepository,
  radarrIntegrationService,
  sonarrIntegrationService,
  inAppNotificationService,
);
export const mediaSyncService = encryption
  ? new MediaSyncService(jellyfinRepository, mediaSyncRepository, encryption, undefined, (integrationId) =>
      acquisitionService.notifyAvailableAfterJellyfinSync(integrationId),
    )
  : undefined;
export const bootstrapService = mediaSyncService
  ? new BootstrapService(bootstrapRepository, mediaSyncService, recommendationService)
  : undefined;
export const strmImportService = new StrmImportService(m3uEditorRepository, mediaSyncService, inAppNotificationService);
export const followService = new FollowService(
  followRepository,
  tmdbMetadataService,
  acquisitionService,
  inAppNotificationService,
);
export const releaseService = new ReleaseService(operationalRepository);
export const notificationService = new NotificationService(
  notificationRepository,
  encryption,
  new NtfyClient(),
  releaseService,
);
export const activityService = new ActivityService(activityRepository);
export const backupService = new BackupService();
export const operationalService = new OperationalService(operationalRepository);
export const libraryService = new LibraryService(libraryRepository);
export const collectionService = new CollectionService(collectionRepository);
export const mediaRatingService = new MediaRatingService(
  mediaRatingRepository,
  tmdbMetadataService,
  radarrIntegrationService,
);
export const jobActivityService = new JobActivityService(new JobActivityRepository());
export const visibilityService = new VisibilityService(visibilityRepository);
export const watchingNowService = new WatchingNowService(jellyfinIntegrationService, watchingNowRepository);
export const appStatusService = new AppStatusService(
  recommendationService,
  inAppNotificationService,
  mediaSyncService,
  strmImportService,
  mediaRatingService,
  m3uEditorIntegrationService,
  bootstrapService,
  acquisitionService,
);
