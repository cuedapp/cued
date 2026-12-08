import Image from "next/image";
import { notFound } from "next/navigation";
import { ArrowRight, CalendarDays, Clock3, ExternalLink, MonitorPlay, Sparkles, Star, Tv2 } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import {
  formatDisplayDate,
  formatDisplayTime,
  formatLongDate,
  formatRelativeDate,
  isDateOnlyBeforeToday,
  parseDateOnly,
} from "@/lib/date-time";
import { formatPercentage } from "@/lib/ratings";
import { ContentRatingBadge } from "@/components/content-rating-badge";
import { getCurrentUser } from "@/server/auth/session";
import {
  acquisitionService,
  followService,
  jellyfinIntegrationService,
  m3uEditorIntegrationService,
  mediaRatingService,
  radarrIntegrationService,
  recommendationService,
  sonarrIntegrationService,
  tasteService,
  tmdbMetadataService,
} from "@/server/application/services";
import { tmdbImageUrl } from "@/server/integrations/tmdb/client";
import { MediaPoster } from "@/components/media-poster";
import { BackButton } from "@/components/back-button";
import { RatingForm } from "../../../history/rating-form";
import { MovieStrmManagementButton } from "@/components/movie-strm-management-button";
import { RequestButton, StrmImportPoller } from "@/components/request-button";
import { FollowButton } from "@/components/follow-button";
import { MediaCapabilityBadges } from "@/components/media-capability-badges";
import { MediaRatings } from "@/components/media-ratings";
import { MediaCarousel } from "@/components/media-carousel";
import { MediaCard } from "@/components/media-card";
import { RecommendationCard } from "@/components/recommendation-card";
import { RecommendationCardActions } from "@/components/recommendation-card-actions";
import { Button } from "@/components/ui/button";
import { SeasonGuide } from "@/components/season-guide";
import { PosterBadge } from "@/components/poster-badge";
import { WatchedBadge } from "@/components/watched-badge";

export default async function TitlePage({ params }: { params: Promise<{ type: string; id: string }> }) {
  const { type, id: rawId } = await params;
  const id = Number(rawId);
  if ((type !== "movie" && type !== "series") || !Number.isSafeInteger(id) || id <= 0) notFound();
  const user = await getCurrentUser();
  if (!user) notFound();
  const locale = await getLocale();
  const t = await getTranslations("Title");
  const historyT = await getTranslations("History");
  const recommendationT = await getTranslations("Recommendations");
  const recommendationCardT = await getTranslations("RecommendationCard");
  const libraryT = await getTranslations("Library");
  let title;
  try {
    title = await tmdbMetadataService.getTitle(user.id, type, id, locale);
  } catch {
    notFound();
  }
  const trailer =
    title.videos.find((video) => video.site === "YouTube" && video.type === "Trailer" && video.official) ??
    title.videos.find((video) => video.site === "YouTube" && video.type === "Trailer");
  const collectionDetailsPromise = title.collection
    ? tmdbMetadataService.getCollectionMetadata(title.collection.id, locale).catch(() => undefined)
    : Promise.resolve(undefined);
  const providerService = type === "movie" ? radarrIntegrationService : sonarrIntegrationService;
  const [
    history,
    recommendation,
    acquisition,
    isFollowing,
    ratings,
    related,
    jellyfin,
    jellyfinItemId,
    follows,
    collectionDetails,
    movieStrmManagement,
  ] = await Promise.all([
    tasteService.getHistory(user.id),
    recommendationService.getForTitle(user.id, type, id),
    providerService.getOverview(),
    followService.isFollowing(user.id, type, id),
    mediaRatingService.getTitleRatings(type, id, title.rating, title.voteCount).catch(() =>
      title.rating > 0
        ? [
            {
              source: "tmdb" as const,
              value: title.rating,
              scale: 10,
              normalizedScore: title.rating,
              votes: title.voteCount ?? null,
            },
          ]
        : [],
    ),
    tmdbMetadataService.getRecommendationsForUser(user.id, type, id, locale).catch(() => ({ results: [] })),
    jellyfinIntegrationService.getOverview(),
    tmdbMetadataService.getAccessibleJellyfinItemId(user.id, type, id).catch(() => undefined),
    followService.list(user.id),
    collectionDetailsPromise,
    user.role === "admin" && type === "movie"
      ? m3uEditorIntegrationService.getMovieStrmManagement(user.id, id, locale).catch(() => undefined)
      : undefined,
  ]);
  const hasMovieStrmManagement = Boolean(movieStrmManagement && movieStrmManagement.status !== "unavailable");
  const showRequestButton =
    acquisition.configured || (!hasMovieStrmManagement && (title.m3uAvailable || title.strmPending));
  const acquisitionOptions = acquisition.configured
    ? await providerService.getOptions().catch(() => ({ rootFolders: [], qualityProfiles: [], tags: [] }))
    : { rootFolders: [], qualityProfiles: [], tags: [] };
  const allowRequestOptions = user.role === "admin" || !user.requestsRequireApproval;
  const acquisitionState = acquisition.configured
    ? await acquisitionService.getState(type, id).catch(() => "requestable" as const)
    : ("unavailable" as const);
  const relatedTitles = related.results.slice(0, 12);
  const [relatedFeedback, relatedRequestStates] = await Promise.all([
    recommendationService.getFeedbackByTitles(
      user.id,
      relatedTitles.map((item) => ({ type: item.type, tmdbId: item.id })),
    ),
    acquisitionService
      .getStates(relatedTitles.map((item) => ({ type: item.type, tmdbId: item.id })))
      .catch(() => ({}) as Record<string, "idle" | "pending" | "existing">),
  ]);
  const historyItem = history.find((item) => item.tmdbId === id && item.kind === type);
  const likedSources = recommendation?.sourceTitles.filter((source) => source.reason === "liked") ?? [];
  const watchedSources = recommendation?.sourceTitles.filter((source) => source.reason === "watched") ?? [];
  const followedPeople = new Set(
    follows.filter((follow) => follow.targetType === "person").map((follow) => follow.tmdbId),
  );
  const followedTitles = new Set(
    follows
      .filter((follow) => follow.targetType === "movie" || follow.targetType === "series")
      .map((follow) => `${follow.targetType}:${follow.tmdbId}`),
  );
  const jellyfinUrl = jellyfin.externalUrl ?? jellyfin.baseUrl;
  const jellyfinHref =
    jellyfinUrl && jellyfinItemId
      ? `${jellyfinUrl.replace(/\/$/, "")}/web/#/details?id=${encodeURIComponent(jellyfinItemId)}`
      : undefined;
  const productionCountries = title.productionCountries ?? [];
  const networks = title.networks ?? [];
  const metadata = [
    title.originalTitle !== title.title ? { label: t("originalTitle"), value: title.originalTitle } : undefined,
    title.originalLanguage
      ? { label: t("originalLanguage"), value: displayLanguage(title.originalLanguage, locale) }
      : undefined,
    productionCountries.length > 0
      ? { label: t("productionCountries"), value: productionCountries.map((country) => country.name).join(", ") }
      : undefined,
    networks.length > 0
      ? { label: t("networks"), value: networks.map((network) => network.name).join(", ") }
      : undefined,
    title.status ? { label: t("status"), value: title.status } : undefined,
    title.nextAirDate
      ? {
          label: t("nextEpisode"),
          value: formatDisplayDate(parseDateOnly(title.nextAirDate), user.dateFormat, locale),
        }
      : undefined,
  ].filter((item): item is { label: string; value: string } => Boolean(item));

  return (
    <div className="space-y-10">
      <section className="relative -mx-5 -mt-5 overflow-hidden border-b border-border/60 sm:-mx-8 sm:-mt-8 lg:-mx-12 lg:-mt-12">
        {title.backdropPath && (
          <div className="absolute inset-0">
            <Image
              src={tmdbImageUrl(title.backdropPath, "original")}
              alt=""
              fill
              priority
              sizes="100vw"
              className="object-cover opacity-30"
            />
            <div className="absolute inset-0 bg-linear-to-b from-background/30 via-background/75 to-background" />
          </div>
        )}
        <div className="absolute left-5 top-5 z-10 rounded-lg bg-background/70 px-3 py-2 backdrop-blur-sm sm:left-8 sm:top-8 lg:left-12 lg:top-12">
          <BackButton />
        </div>
        <div className="relative flex w-full flex-col gap-8 px-5 pb-12 pt-16 sm:px-8 md:flex-row md:items-end lg:px-12 lg:pt-28">
          <MediaPoster
            path={title.posterPath}
            alt={title.title}
            priority
            className="w-40 shrink-0 rounded-2xl shadow-2xl sm:w-52"
          />
          <div className="max-w-3xl pb-2">
            <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
              <span>{t(`types.${title.type}`)}</span>
              {title.date && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background/70 px-2.5 py-1 font-medium text-foreground backdrop-blur-sm">
                  <CalendarDays className="size-4 text-primary" />
                  {t(
                    title.type === "movie"
                      ? isDateOnlyBeforeToday(title.date)
                        ? "releasedAt"
                        : "releaseDate"
                      : "firstAirDate",
                    { date: formatLongDate(parseDateOnly(title.date), locale, user.dateFormat) },
                  )}
                </span>
              )}
              <ContentRatingBadge age={title.contentRatingAge} variant="detail" />
              {title.runtimeMinutes && (
                <span className="inline-flex items-center gap-1">
                  <Clock3 className="size-4" />
                  {t("minutes", { count: title.runtimeMinutes })}
                </span>
              )}
            </div>
            <h1 className="mt-3 break-words font-display text-4xl font-semibold tracking-tighter sm:text-5xl lg:text-6xl">
              {title.title}
            </h1>
            {title.tagline && <p className="mt-3 text-lg italic text-muted-foreground">{title.tagline}</p>}
            <div className="mt-5">
              <MediaRatings
                ratings={ratings}
                ratingLabel={t("externalRatings")}
                links={{
                  tmdb: `https://www.themoviedb.org/${type === "series" ? "tv" : "movie"}/${id}`,
                  ...(title.imdbId ? { imdb: `https://www.imdb.com/title/${title.imdbId}/` } : {}),
                }}
                labels={{
                  imdb: libraryT("ratingSources.imdb"),
                  rottenTomatoes: libraryT("ratingSources.rottenTomatoes"),
                  metacritic: libraryT("ratingSources.metacritic"),
                  tmdb: libraryT("ratingSources.tmdb"),
                  trakt: libraryT("ratingSources.trakt"),
                }}
              />
            </div>
            <div className="mt-5 flex items-center gap-2">
              {title.watched && <WatchedBadge label={t("watched")} compact={false} />}
              {title.partiallyWatched && <WatchedBadge state="partial" label={t("partiallyWatched")} compact={false} />}
              <MediaCapabilityBadges
                available={title.available}
                strmAvailable={title.strmAvailable}
                strmPending={title.strmPending}
                strmRequestable={title.m3uAvailable}
                availableLabel={t("available")}
                strmAvailableLabel={t("strmAvailable")}
                strmPendingLabel={t("strmPending")}
                strmRequestableLabel={t("strmRequestable")}
              />
            </div>
            {title.strmPending && (
              <>
                {!showRequestButton && <StrmImportPoller type={type} tmdbId={id} />}
                <p
                  className="mt-3 max-w-xl rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm leading-6 text-foreground"
                  role="status"
                >
                  {t("strmPendingDetail")}
                </p>
              </>
            )}
            <div className="mt-5 flex flex-wrap gap-2">
              {jellyfinHref && (
                <Button asChild variant="outline">
                  <a href={jellyfinHref} target="_blank" rel="noreferrer">
                    <MonitorPlay className="size-4" />
                    {t("watchOnJellyfin")}
                    <ExternalLink className="size-3.5" />
                  </a>
                </Button>
              )}
              <FollowButton targetType={type} tmdbId={id} initialFollowing={isFollowing} />
              {showRequestButton && (
                <RequestButton
                  type={type}
                  tmdbId={id}
                  allowOptions={allowRequestOptions}
                  arrAvailable={acquisition.configured}
                  strmAvailable={
                    !hasMovieStrmManagement &&
                    title.m3uAvailable &&
                    !title.available &&
                    !title.strmAvailable &&
                    !title.strmPending
                  }
                  strmAlreadyAvailable={title.strmAvailable}
                  strmImportPending={title.strmPending}
                  strmManageable={hasMovieStrmManagement}
                  options={{
                    rootFolders: acquisitionOptions.rootFolders,
                    profiles: acquisitionOptions.qualityProfiles,
                    defaultRootFolderPath: acquisition.rootFolderPath,
                    defaultProfileId: acquisition.qualityProfileId,
                  }}
                  initialState={
                    title.available
                      ? "available"
                      : acquisitionState === "existing" || acquisitionState === "pending"
                        ? acquisitionState
                        : "idle"
                  }
                />
              )}
              {hasMovieStrmManagement && <MovieStrmManagementButton tmdbId={id} />}
            </div>
            <div className="mt-5 flex flex-wrap gap-2">
              {title.genres.map((genre) => (
                <span key={genre.id} className="rounded-full border border-border bg-background/60 px-3 py-1 text-xs">
                  {genre.name}
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="max-w-4xl">
        <h2 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{t("overview")}</h2>
        <p className="mt-4 whitespace-pre-line text-base leading-8 text-muted-foreground">
          {title.overview || t("noOverview")}
        </p>
        {title.type === "series" && (
          <>
            <div className="mt-5 flex gap-6 text-sm">
              <span>{t("seasons", { count: title.seasons ?? 0 })}</span>
              <span>{t("episodes", { count: title.episodes ?? 0 })}</span>
            </div>
            {title.seasonDetails && title.seasonDetails.length > 0 && (
              <SeasonGuide seriesId={title.id} seasons={title.seasonDetails} dateFormat={user.dateFormat} />
            )}
          </>
        )}
        {metadata.length > 0 && (
          <dl className="mt-7 grid gap-x-8 gap-y-5 border-t border-border/70 pt-6 sm:grid-cols-2 lg:grid-cols-3">
            {metadata.map((item) => (
              <div key={item.label}>
                <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{item.label}</dt>
                <dd className="mt-1 text-sm leading-6 text-foreground">{item.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {title.collection && (
          <section className="mt-7 rounded-2xl border border-border bg-card p-4 sm:p-5">
            <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center lg:grid-cols-[auto_minmax(0,1fr)_auto]">
              <MediaPoster
                path={collectionDetails?.posterPath ?? title.collection.posterPath}
                alt={title.collection.name}
                className="h-32 w-22 shrink-0 rounded-xl border border-border"
              />
              <div className="min-w-0 flex-1 self-center">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t("partOfCollection")}
                </p>
                <h2 className="mt-1 font-display text-2xl font-semibold tracking-tight">{title.collection.name}</h2>
                {collectionDetails?.overview && (
                  <p className="mt-2 line-clamp-3 text-sm leading-6 text-muted-foreground">
                    {collectionDetails.overview}
                  </p>
                )}
                {collectionDetails && (
                  <p className="mt-2 text-sm text-muted-foreground">
                    {t("collectionTitleCount", { count: collectionDetails.parts.length })}
                  </p>
                )}
              </div>
              <Button asChild variant="outline" className="w-full sm:col-span-2 lg:col-span-1 lg:w-auto">
                <Link href={`/collections/${title.collection.id}` as const}>
                  {t("viewCollection")}
                  <ArrowRight className="size-4" />
                </Link>
              </Button>
            </div>
          </section>
        )}
      </section>

      {recommendation && (
        <section className="max-w-4xl rounded-2xl border border-primary/25 bg-primary/5 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
                <Sparkles className="size-5" />
              </span>
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary">{t("recommendedForYou")}</p>
                <h2 className="mt-1 font-display text-2xl font-semibold">{t("recommendationDetails")}</h2>
              </div>
            </div>
            <span className="rounded-full bg-primary px-3 py-1.5 text-sm font-bold text-primary-foreground">
              {formatPercentage(recommendation.matchPercent)}
            </span>
          </div>
          <div className="mt-5 space-y-2 text-sm leading-6 text-muted-foreground">
            {recommendation.aiExplanation && (
              <div className="rounded-xl border border-primary/20 bg-background/50 p-4">
                <p className="text-sm font-medium text-foreground">{recommendationCardT("aiReason")}</p>
                <p className="mt-1 text-foreground">{recommendation.aiExplanation}</p>
              </div>
            )}
            {likedSources.length > 0 && (
              <p>
                {recommendationT("becauseTitles", { titles: likedSources.map((source) => source.title).join(", ") })}
              </p>
            )}
            {watchedSources.length > 0 && (
              <p>
                {recommendationT("becauseWatched", { titles: watchedSources.map((source) => source.title).join(", ") })}
              </p>
            )}
            {likedSources.length === 0 && watchedSources.length === 0 && recommendation.reasons.length > 0 && (
              <p>{recommendationT("becauseGenres", { genres: recommendation.reasons.join(", ") })}</p>
            )}
          </div>
        </section>
      )}

      {historyItem && (
        <section className="w-full rounded-2xl border border-border/70 bg-card p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-2xl font-semibold tracking-tight">{t("yourRating")}</h2>
            {historyItem.lastPlayedAt && (
              <div
                className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground"
                title={`${formatDisplayDate(historyItem.lastPlayedAt, user.dateFormat, locale)} ${formatDisplayTime(historyItem.lastPlayedAt, user.timeFormat, locale)}`}
              >
                <Clock3 className="size-3.5" />
                {historyT("watchedAt", {
                  date: formatRelativeDate(historyItem.lastPlayedAt, new Date(), locale, user.dateFormat),
                  time: formatDisplayTime(historyItem.lastPlayedAt, user.timeFormat, locale),
                })}
              </div>
            )}
          </div>
          <RatingForm
            mediaItemId={historyItem.id}
            rating={historyItem.rating}
            feedback={historyItem.feedback}
            tags={historyItem.tags ?? []}
            excluded={historyItem.excluded}
          />
        </section>
      )}

      {trailer && (
        <section>
          <h2 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{t("trailer")}</h2>
          <div className="mt-5 aspect-video w-full overflow-hidden rounded-3xl border border-border bg-black">
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(trailer.key)}`}
              title={trailer.name}
              className="size-full"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          </div>
        </section>
      )}

      {title.cast.length > 0 && (
        <section>
          <div className="mt-4">
            <MediaCarousel
              heading={<h2 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{t("cast")}</h2>}
              previousLabel={t("previousCast")}
              nextLabel={t("nextCast")}
            >
              {title.cast.slice(0, 10).map((person) => (
                <div
                  key={`${person.id}-${person.role}`}
                  className="basis-32 min-w-32 shrink-0 snap-start sm:basis-36 sm:min-w-36"
                >
                  <MediaCard
                    href={`/people/${person.id}`}
                    posterPath={person.profilePath}
                    title={person.name}
                    person
                    secondary={person.role}
                    footer={
                      <div className="grid grid-cols-1">
                        <FollowButton
                          targetType="person"
                          tmdbId={person.id}
                          initialFollowing={followedPeople.has(person.id)}
                          iconOnly
                        />
                      </div>
                    }
                  />
                </div>
              ))}
            </MediaCarousel>
          </div>
        </section>
      )}

      {title.crew.length > 0 && (
        <section>
          <h2 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{t("crew")}</h2>
          <div className="mt-4 flex flex-wrap gap-3">
            {title.crew.map((person) => (
              <Link
                key={`${person.id}-${person.role}`}
                href={`/people/${person.id}` as const}
                className="rounded-xl border border-border bg-card px-4 py-3 hover:border-primary/40"
              >
                <span className="font-medium">{person.name}</span>
                <span className="ml-2 text-sm text-muted-foreground">{person.role}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {related.results.length > 0 && (
        <section>
          <div className="mt-4">
            <MediaCarousel
              heading={
                <div>
                  <div className="flex items-center gap-2">
                    <Tv2 className="size-5 text-primary" />
                    <h2 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">
                      {t("relatedTitles")}
                    </h2>
                  </div>
                  <p className="mt-2 text-sm text-muted-foreground">{t("relatedTitlesHelp")}</p>
                </div>
              }
              showMoreHref="/recommendations"
              showMoreLabel={t("showMoreRelated")}
              previousLabel={t("previousRelated")}
              nextLabel={t("nextRelated")}
            >
              {relatedTitles.map((item) => {
                const hasRequest =
                  acquisition.configured || item.m3uAvailable || item.strmManageable || item.strmPending;
                return (
                  <div key={`${item.type}:${item.id}`} className="basis-40 min-w-40 shrink-0 snap-start lg:basis-44">
                    <RecommendationCard
                      item={{
                        tmdbId: item.id,
                        mediaType: item.type,
                        title: item.title,
                        posterPath: item.posterPath ?? null,
                        releaseDate: item.date ?? null,
                        matchPercent: 0,
                        available: item.available,
                        watched: item.watched,
                        partiallyWatched: item.partiallyWatched,
                        strmAvailable: item.strmAvailable,
                        strmPending: item.strmPending,
                        m3uAvailable: item.m3uAvailable,
                        aiExplanation: null,
                        contentRatingAge: item.contentRatingAge,
                      }}
                      topLeft={
                        item.rating > 0 ? (
                          <PosterBadge>
                            <Star className="size-3 fill-current text-primary" />
                            {item.rating.toFixed(1)}
                          </PosterBadge>
                        ) : undefined
                      }
                      availableLabel={t("available")}
                      strmAvailableLabel={t("strmAvailable")}
                      strmPendingLabel={t("strmPending")}
                      strmRequestableLabel={t("strmRequestable")}
                      typeLabel={t(`types.${item.type}`)}
                      whyLabel={t("relatedTitles")}
                      closeLabel={recommendationCardT("close")}
                      aiReasonLabel={recommendationCardT("aiReason")}
                      watchedLabel={t("watched")}
                      partiallyWatchedLabel={t("partiallyWatched")}
                      footer={
                        <RecommendationCardActions
                          feedbackTarget={{
                            mediaType: item.type,
                            tmdbId: item.id,
                            title: item.title,
                            overview: item.overview,
                          }}
                          feedback={relatedFeedback.get(`${item.type}:${item.id}`) ?? null}
                          follow={{
                            targetType: item.type,
                            tmdbId: item.id,
                            initialFollowing: followedTitles.has(`${item.type}:${item.id}`),
                          }}
                          request={
                            hasRequest
                              ? {
                                  type: item.type,
                                  tmdbId: item.id,
                                  options: {
                                    rootFolders: acquisitionOptions.rootFolders,
                                    profiles: acquisitionOptions.qualityProfiles,
                                    defaultRootFolderPath: acquisition.rootFolderPath,
                                    defaultProfileId: acquisition.qualityProfileId,
                                  },
                                  allowOptions: allowRequestOptions,
                                  arrAvailable: acquisition.configured,
                                  strmAvailable:
                                    item.m3uAvailable && !item.available && !item.strmAvailable && !item.strmPending,
                                  strmAlreadyAvailable: item.strmAvailable,
                                  strmImportPending: item.strmPending,
                                  strmManageable: item.strmManageable,
                                  initialState: item.available
                                    ? "available"
                                    : (relatedRequestStates[`${item.type}:${item.id}`] ?? "idle"),
                                }
                              : undefined
                          }
                        />
                      }
                    />
                  </div>
                );
              })}
            </MediaCarousel>
          </div>
        </section>
      )}
    </div>
  );
}

function displayLanguage(code: string, locale: string) {
  try {
    return new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}
