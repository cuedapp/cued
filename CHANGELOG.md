# Changelog

All notable Cued releases are documented here. GitHub Release descriptions should include the matching section from this file.

## Unreleased

## [0.10.0] — Movie STRM management

### Added

- Administrators can change a movie's M3U Editor source in place or remove its STRM pointer from the movie detail page or card without affecting a Radarr download. Existing pointers can be adopted when Cued verifies a unique match.

### Changed

- Updated production dependencies, including Next.js 16.5 and the PostgreSQL client 4.2, plus development tools and GitHub workflow dependencies.

### Upgrade notes

- Migrations `0056`–`0058` add the managed movie registry and recovery records. They run automatically at startup. Back up PostgreSQL, `CUED_ENCRYPTION_KEY`, and the shared STRM volume before upgrading. Existing pointers are not rewritten or adopted by the migrations.

## [0.9.0] — Administrator notifications and security updates

### Added

- Added administrator in-app notifications for new approval-required requests and a shared pending-request count badge in desktop and mobile navigation.

### Security

- Updated transitive tooling dependencies to address known advisories in Vite, esbuild, and source-map-js. The production dependency audit is clean; one high-severity development-only advisory remains in `braces` through `eslint-config-next`, with no patched upstream release available.

## [0.8.7] — Seasonal filters and setup reliability

### Added

- Added a "Test connection" button to the TMDB, Radarr/Sonarr, AI, ntfy and M3U Editor setup steps. The test paths and the "Connection verified" message already existed, but the wizard forms had no way to trigger them; the M3U Editor step could not load its playlists without it. These setup forms also keep what was typed after a test or a failed save instead of being cleared.
- Added a shared project glossary for agents and contributors, defining release completion, delivery states, versioning and product terminology.
- Added genre and minimum-rating filters and feed-order, popularity, rating, and release-date sorting to Seasonal. Genre choices use TMDB's localized movie and series catalogues, and All titles and Upcoming apply filters and sorting before pagination.

### Changed

- Clarified agent-facing document responsibilities and task routing, separated release definitions from publication procedures, and moved STRM operator guidance into the README.
- Aligned Seasonal with the shared Filter & Sort panel and existing Jellyfin, STRM, M3U Editor, and Not available source filters. Renamed Library membership to Library and explained how library entries differ from IPTV offers in English, Swedish, and Dutch.
- Updated production and development dependency groups, including Next.js 16.4.2 and React 19.3.1.

### Fixed

- Fixed the Acquisition setup step saving only the first form. "Save and continue" and Enter now save every changed form (Radarr, Sonarr, M3U Editor), skip untouched forms, and continue only if all saves succeed. Controls wait for hydration before accepting input and prevent overlapping tests, edits, and navigation during submission.
- Fixed first-run setup failing with "Administrator access required" after Jellyfin imports users. A durable installation-level first-login marker now closes anonymous setup access only after a successful sign-in, and deleting users or restoring an older backup cannot reopen a claimed installation.
- Fixed M3U setup dropping playlist and library selections, treating a connection test as a save, and waiting for a batch timeout instead of reporting a missing playlist. Setup retains ARR discovery options and edited defaults after failed saves and retesting.
- Fixed M3U setup replacing the documented `admin` playback username with the Xtream account username. Blank overrides now use `admin`, while explicit overrides are preserved.
- Fixed Jellyfin setup not persisting selected libraries, displaying a disabled scan schedule as Daily, resetting saved schedules when reloading libraries, and ignoring edited connection details when continuing.
- Count accessible STRM entries as in-library titles without counting M3U-only offers, retain sorting across Show more and reloads, and clear incompatible genre selections when changing media type.

### Upgrade notes

- Migration `0055_durable_first_login` records installation setup ownership and backfills existing login/bootstrap history. It runs automatically at startup. Back up PostgreSQL and `CUED_ENCRYPTION_KEY` before upgrading.

## [0.8.6] — Seasonal discovery and shared card actions

### Added

- Added per-user seasonal themes, TMDB keyword browsing, Jellyfin/M3U/STRM availability, filters, and a dashboard preview. Theme preferences live in personal Settings; Seasonal includes theme-scoped Trending and Upcoming feeds.
- Aligned Seasonal with Explore's shared filters, compact cards, icon badges, follow/request footers and Show more loading; removed numbered pagination and its missing intl page-variable error.

### Fixed

- Aligned Seasonal theme and feed controls, removed the settings shortcut from its toolbar, and reused dashboard recommendation cards for seasonal picks, including persisted feedback, follow/request actions and title-detail links.
- Passed the active locale explicitly with recommendation feedback and restore forms instead of reading route-only root parameters inside Server Actions.
- Browser tests reset their isolated database before every test across spec files, preventing integration configuration from leaking between scenarios.

### Upgrade notes

- Migration `0054_seasonal_discovery` adds per-user seasonal theme preferences and runs automatically on startup. Back up PostgreSQL and `CUED_ENCRYPTION_KEY` before upgrading.
- Choose themes in personal Settings to enable the dashboard preview and set the default browsing theme. The Seasonal page can browse every curated theme without changing saved preferences.
- Includes the Jellyfin collection availability fix from 0.8.5. When upgrading from 0.8.4 or earlier, run a full Jellyfin library sync in Cued to restore affected catalogue entries and their availability.

## [0.8.5] — Jellyfin collection availability fix

### Fixed

- Fixed Jellyfin catalogue sync omitting movies inside collections, observed with Jellyfin 12.1.0. Cued now explicitly disables box-set collapsing for media-item queries, preventing existing movies from being incorrectly marked as removed and losing STRM availability.

### Upgrade notes

- After upgrading, run a full Jellyfin library sync in Cued to restore affected catalogue entries and their availability. Another sync on an older Cued release repeats the omission.
- No database migrations or changes to STRM files.

## [0.8.4] — STRM status and workflow updates

### Changed

- Made newly available STRM episodes stand out from series that are up to date.
- Updated GitHub Actions: `actions/checkout` v5 to v7,
  `actions/setup-node` v5 to v7, `actions/upload-artifact` v4 to v7, and
  `github/gh-aw-actions` 0.89.21 to 0.89.22.
- Updated development dependencies: `@types/node` 26.6.2 to 26.6.3 and
  Vitest 5.0.1 to 5.0.2.

### Fixed

- Preserved selected sources when comparing episode coverage; comparison does not
  save source choices before resync.

### Tests

- Extended STRM source-merge browser coverage for pending episode status and
  source-selection retention.

## [0.8.3] — STRM source selection improvements

### Changed

- Added optional secondary IPTV source selection to STRM requests from cards
  and title details; primary sources take precedence for duplicate episodes.
- Kept saved managed-series sources visible when catalogue entries disappear
  and disabled resync until the source selection can be resolved.
- Standardized managed and untracked series controls so single-source rows
  display consistently with multi-source rows.

## [0.8.2] — STRM episode management and model updates

### Added

- Added managed STRM series episode checks and resyncs. Administrators can
  review pending episodes and manually add episodes or update stream pointers;
  automatic updates remain optional and run after availability refreshes.
- Added optional persisted secondary-source merging for matching M3U Editor
  series. Administrators can compare episode coverage without writing files;
  the primary wins shared season/episode numbers and the secondary fills gaps.
  Manual and automatic resyncs use the selected sources. Added migrations
  `0052_managed_strm_series` and `0053_freezing_jamie_braddock`.
- Added GPT-6 Luna as the default model for direct OpenAI and OpenRouter,
  retaining GPT-5.6 Luna as a selectable option. Updated cost estimates and
  OpenRouter request parameters for structured outputs.

### Changed

- Updated production and development dependencies: `lucide-react` 1.47.0 to
  1.48.0, `next-intl` 4.14.6 to 4.14.7, `eslint-config-next` 16.3.5 to
  16.3.6, and Prettier 3.9.8 to 3.9.9.
- Updated GitHub Actions: `actions/checkout` and `actions/setup-node` from v5
  to v7, and `github/gh-aw-actions` from 0.87.10 to 0.89.21.
- Routed npm and GitHub Actions Dependabot updates to `develop`.

### Fixed

- Updated Next.js from 16.3.5 to 16.3.6, addressing
  [GHSA-vcvr-r3jv-pc5j](https://github.com/vercel/next.js/security/advisories/GHSA-vcvr-r3jv-pc5j).

### Tests

- Added isolated Playwright coverage for STRM source coverage comparison.
- Made the rolling 14-day activity trend test deterministic by freezing its
  system date.

## [0.8.1] — Reliable onboarding and resilient background work

### Added

- Added a persisted installation-bootstrap lifecycle that coordinates the
  first-login sequence: full Jellyfin synchronization, recommendation
  generation, and dashboard readiness.
- Added an ordered, localized onboarding progress surface in English, Swedish,
  and Dutch, including links to the relevant integration or activity page.
- Added an authenticated retry action for failed bootstrap work.
- Added migration `0051_reliable_bootstrap` and included bootstrap state in full
  backup and restore flows.

### Changed

- Initial recommendations now wait until the required Jellyfin catalogue and
  activity data have synchronized.
- Duplicate login attempts cannot launch duplicate bootstrap work.
- Bootstrap state survives page reloads and application restarts through
  database-backed run records and an in-process reconciler.
- Stale recommendation runs are recovered after interruption, and bootstrap
  failure states remain explicit until safely retried.
- Existing recurring synchronization, recommendation scheduling, and
  administrator sync, abort, and recovery controls remain independent.
- Standardized route loading, error, and empty states across the dashboard,
  statistics, search, activity, collections, profiles, explore, and requests
  surfaces.
- Improved route loading feedback and mobile layout behavior by moving large
  dashboard and statistics sections behind focused loading boundaries.

### Verification

- Verified with formatting, linting, strict TypeScript checking, the full
  Vitest suite, a production webpack build, local database migration, and
  browser smoke tests covering failed, running, retry, restart, and ready
  bootstrap states.

## [0.8.0] — Guided setup wizard

### Added

- Replaced the Jellyfin-only first-run page with a responsive, localized
  setup wizard for Jellyfin, TMDB, acquisition, AI and notification providers.
  The wizard requires connection tests before saving, guards unsaved changes,
  blocks safely when encryption is unavailable, and hands later provider
  management to **Settings → Integrations**.

## [0.7.2] — Responsive status coordination

This patch reduces persistent browser work during navigation and improves
recovery when a Jellyfin synchronization stops progressing.

### Changed

- Replaced separate shell polling loops with one visibility-aware status
  coordinator for active jobs, recommendation-refresh state, and unread
  notifications. It makes one request at a time, pauses while the page is not
  visible, and increases its cadence only while work is active.
- Disabled eager prefetching for permanent primary navigation. Navigation
  remains client-side, while the shell no longer preloads every dynamic screen
  in the background.
- Consolidated desktop and mobile headers so hidden responsive controls no
  longer create duplicate account menus, job indicators, notification drawers,
  or polling work.
- Replaced the remaining Radix Dropdown Menu account control with React Aria
  Components, so all Cued overlays use one accessible interaction system.
- Restored full-width content on very wide viewports and made dashboard and
  Statistics activity bars expand with their available space.
- Standardized date and time presentation in notifications with each user's
  configured display format.

### Fixed

- Added a visible abort action and automatic stale-run recovery for stalled
  Jellyfin synchronization. Recovery uses an explicit UTC cutoff so it works
  reliably across local time zones.
- Reduced background route and status work that could leave navigation
  unresponsive during sustained browsing on desktop and iOS browsers.

### Verification

- Verified with Prettier, linting, strict TypeScript checking, the full Vitest
  suite, and a production webpack build.

## [0.7.1] — Reliable releases and cinematic live playback

This release strengthens Cued's release safeguards and makes the dashboard's
single live Jellyfin session more focused.

### Added

- Added a cinematic, backdrop-led presentation for one active Jellyfin session,
  including the title, viewer, playback time, session details, and progress.
- Added authenticated Jellyfin backdrop image support with a poster fallback
  when a title has no backdrop.
- Added a refreshed project presentation with contribution and security files,
  a richer README, and an optimized screenshot gallery.

### Changed

- Made the dashboard live-playback area denser: it has no redundant section
  heading, hides entirely while idle, and keeps the existing compact grid for
  simultaneous sessions.
- Deferred History rating controls until they are opened, reducing initial
  page rendering work for large watch histories.
- Release verification now checks formatting and builds the production Docker
  image before a GitHub Release can publish a container.

### Fixed

- Kept mobile navigation client-side, avoiding full-page reloads.
- Fixed mobile Settings overflow from visually hidden backup inputs.
- Stabilized the user-ordering drag-and-drop accessibility identifier to avoid
  a hydration mismatch.
- Recovered valid structured AI output wrapped in Markdown by an upstream
  provider, while retaining strict schema validation before Cued uses it.

### Verification

- Verified with Prettier, linting, strict TypeScript checking, the full Vitest
  suite, a production webpack build, and a local production-image build.

## [0.7.0] — Collections and conversational discovery

This release completes Milestone 19 since v0.6.0, bringing watched-state
awareness, full collection discovery, and controlled conversational
recommendations to Cued.

### Added

- Added watched and partially watched state across movie and series cards,
  title details, collection entries, search, and filters.
- Added imported Jellyfin collection browsing with TMDB-backed and special
  collection classification, collection posters, availability summaries, and
  clearly marked missing titles.
- Added TMDB collection discovery, detail pages, and whole-collection requests
  that respect the selected acquisition source and each user's access.
- Added conversational recommendations with per-user access and daily limits,
  saved conversations, personal-library and broader-TMDB modes, and richer
  recommendation cards.
- Added personalized broader discovery that honors content limits, preferred
  original languages, existing library items, and watched titles.
- Added a tracked Prettier pre-commit hook so local commits cannot introduce
  formatting failures.

### Changed

- Unified poster-card grids across collections and conversational
  recommendations, and improved card density on ultra-wide displays while
  keeping wide page sections readable.
- Reworked the dashboard activity trend into a rolling last-seven-days view.
- Added compact, progressive “Show more” handling to activity and notification
  feeds, matching the Library presentation.
- Made user ordering touch-friendly with hold-to-drag interaction, keyboard and
  button fallbacks, and a compact mobile layout.
- Reordered navigation to prioritize discovery, then library and personal
  activity, with administrative tools at the end.

### Fixed

- Kept collection searching and collection requests in-app rather than reloading
  the page, and placed titles without release dates after dated collection
  entries.
- Corrected collection, conversational recommendation, and mobile card sizing
  so they share the same media-grid behavior.
- Resolved experimental container verification failures caused by unformatted
  source files.

### Milestone status

- Milestone 19 is complete. The next work will focus on public project
  presentation, documentation, and future product milestones.

### Verification

- Verified with Prettier, linting, strict TypeScript checking, the full Vitest
  suite, and a production webpack build.

## [0.6.0] — Household discovery and live activity

This release includes the Milestone 19 work completed since v0.5.1. Milestone
19 remains in progress; collection discovery and requests, conversational AI
recommendations, and the remaining roadmap items are not part of this release.

### Added

- Added Explore for trending and upcoming movies and series, with media-type,
  genre, rating, language, daily-show, and sort controls, progressive loading,
  and preserved filters when navigating to and from title details.
- Added preferred original-language settings and applied them to discovery and
  recommendations.
- Added privacy-aware live Jellyfin sessions to the start page, including
  playback progress and session details, support for multiple concurrent
  sessions, and a ten-second refresh interval.
- Added a shared poster-badge treatment for ratings and media metadata across
  library, search, Explore, recommendation, collection, and person-related
  cards.
- Added user-selectable, localized date formats, including readable
  day-first and month-first dates, and included the preference in user backup
  and restore.

### Changed

- Made past title dates read as “Released on” rather than future-tense release
  copy, and applied each user's chosen date format to relevant title and
  activity dates.
- Hid guest and self appearances by default on person detail pages.
- Improved content-rating and media-type badge consistency while retaining
  separate visual treatment for availability and other distinct card actions.

### Fixed

- Corrected notification detail rendering so title placeholders and followed
  user names display correctly.

### Milestone status

- Milestone 19 is not complete in this release. Collection importing and
  discovery, collection requests, and administrator-controlled AI
  recommendation conversations remain planned work.

### Verification

- Verified with linting, strict TypeScript checking, the full Vitest suite, and
  a production webpack build.

## [0.5.1] — Visibility and responsive browsing refinements

### Added

- Added administrator-controlled visibility for aggregate server statistics and
  shared recent activity, including live navigation updates for regular users.
- Added a per-user content-age limit backed by normalized provider ratings and
  enforced it across supported discovery, search, recommendations, and shared
  activity paths.
- Added a shared accessible segmented control for dashboard and Statistics
  views, plus reusable progressive “Show more” lists for request queues and
  upcoming followed titles.

### Changed

- Consolidated dashboard personal and shared recent activity into one compact,
  twelve-item view that defaults to shared activity only when it is permitted.
- Improved request, STRM import, request-history, and Following scalability by
  showing twelve items initially and loading more on demand.
- Refined mobile request cards so status and actions no longer crowd media
  information, and established a clearer responsive heading hierarchy across
  application, profile, discovery, and detail pages.

### Fixed

- Kept age-restricted titles non-navigable in shared recent activity and show a
  clear explanation instead.
- Corrected local version reporting to reflect the v0.5 release line.

### Verification

- Verified with linting, strict TypeScript checking, the full Vitest suite, a
  production webpack build, and desktop/mobile local UI checks.

## [0.5.0] — UI consistency, statistics, and user administration

This release includes the application changes merged after v0.4.2. The
Jellyfin 12 compatibility fixes remain documented in the v0.4.2 section below.

### Highlights

- Added consistent integration synchronization cards, logs, progress states,
  loading feedback, and error handling across Jellyfin and M3U Editor.
- Added richer in-app notifications with per-user preferences, clear read and
  unread states, correct mark-as-read behavior, and navigation-aware sidepeek
  interactions.
- Added Recharts-based dashboard and Statistics visualizations, including
  viewing trends, genres, completed title types, ratings, viewing-time
  heatmaps with hover details, chart/table switching, user filters, and private
  profile statistics.
- Added administrator user access controls, session revocation, drag-and-drop
  and keyboard ordering, inactive-user detail collapsing, and imported-library
  filtering.
- Standardized settings, backup, integration, request, recommendation, and
  responsive card/button patterns across the application.
- Corrected completed-title accounting to require dated activity in imported,
  accessible libraries, and fixed request availability and recommendation
  feedback flows.

### Upgrade notes

- Migration `0039_tense_nebula` adds persisted Cued access state and user order.
- Existing users remain active by default; administrators can adjust access and
  order from Settings → Users.

### Verification

- Verified with linting, strict TypeScript checking, the full Vitest suite, a
  production build, and the local Docker Compose configuration.

## [0.4.2] — Jellyfin 12 synchronization

This release also includes the completed integration, notification, settings,
recommendation, request, statistics, and user-administration refinements
merged since v0.4.1.

### Added

- Added shared integration activity cards with consistent progress, completed,
  failed, and synchronization-log states.
- Added user-specific in-app notification preferences and clearer read/unread
  notification presentation. Notification navigation now marks an item read
  and closes the notification peek.
- Added richer administrator Statistics charts with Recharts, chart/table
  toggles, genre and title-type breakdowns, ratings, viewing-time heatmaps,
  tooltips, user filters, and per-user profile statistics.
- Added administrator controls to deactivate Cued access, revoke sessions,
  reorder users with drag-and-drop or keyboard-friendly move buttons, and keep
  inactive-user details collapsed.
- Added forward migration `0039_tense_nebula` for persisted Cued access state
  and user ordering.

### Changed

- Standardized primary button labels, loading states, integration actions,
  card footers, and responsive settings layouts across providers.
- Improved M3U Editor and Jellyfin refresh feedback, deduplicated refresh
  toasts, and moved toast dismissal to the top-right with desktop bottom-right
  placement.
- Improved recommendation hide/restore interactions with immediate loading
  and list updates, and made hidden recommendation titles inspectable.
- Improved request availability presentation, including available items that
  originated as STRM files and notifications when requested titles become
  available.
- Refined backup and portability controls, light-theme destructive button
  contrast, notification clearing versus marking as read, and settings-page
  organization.
- Added linked series names, season/episode numbers, and episode titles to
  recent activity in Statistics.

### Fixed

- Fixed `/api/jobs/status` failures and PostgreSQL enum comparisons on the
  Requests page.
- Fixed recommendation feedback persistence failures and request/recommendation
  action loading behavior.
- Fixed completed-title statistics counting undated Jellyfin played flags or
  states from libraries a user can no longer access. Viewing activity now
  requires a dated Jellyfin completion in an imported, accessible library.
- Fixed duplicate process-start notifications and missing notification
  delivery for completed request availability.
- Fixed statistics chart server-rendering errors caused by passing functions
  from Server Components to Client Components.

### Fixed

- Restored Jellyfin synchronization on Jellyfin 12 servers that return collections (`BoxSet` items) alongside requested media. Cued now ignores item types outside its supported media model while paging correctly through the full response.
- Fixed integration health updates after a failed sync by serializing failure timestamps safely for PostgreSQL.
- Recorded safe failure categories for manual and scheduled Jellyfin syncs without logging media data, credentials, URLs, or SQL values.

### Verification

- Verified against the configured Jellyfin 12 development server through library import and user-state synchronization, plus focused tests, linting, strict TypeScript checking, and a production build.

## [0.4.1] — Jellyfin 12 compatibility

### Fixed

- Restored Jellyfin connectivity for Jellyfin 12 by using its current MediaBrowser authorization header for API keys. This fixes connection testing, saving the Jellyfin integration, and scheduled synchronization.
- Allowed deployments that set a custom container user and group to write Next.js image-cache files, preventing repeated `/app/.next/cache` permission errors.
- Corrected episode and season watch-state synchronization, completion calculations, and latest-watch dates when Jellyfin libraries contain duplicate episode records or only report completed progress.
- Restored season links and artwork fallbacks in watch history.

### Upgrade notes

- No configuration changes are required. Keep any existing `user: UID:GID` setting in Docker Compose, then pull the updated image and recreate the Cued container.

### Verification

- Verified Jellyfin authorization behavior with focused client tests, linting, strict TypeScript checking, and a production build.

## [0.4.0] — Collections, seasons, and richer title details

This release contains all changes merged after v0.3.3, including the follow-up fixes completed while validating the new discovery and title-detail flows.

### Added

- Added TMDB collection detail pages with artwork, overview, member counts, compact synchronized cards, and collection follow support.
- Added collection previews and a clear “View collection” action to movie detail pages.
- Added detailed series season browsing with season artwork, episode artwork, summaries, air dates, and watched/unwatched state.
- Added watched dates and watched-state indicators for episodes, with matching based on Jellyfin series, season, and episode numbers.
- Added resilient artwork fallbacks for seasons and episodes when TMDB images are unavailable.
- Expanded person credit browsing with compact cards and improved role and credit filtering.

### Changed

- Synchronized title-card feedback actions across library, recommendations, collection, people, and related-title views.
- Feedback actions now reuse the title data already displayed on a card, improving reliability and avoiding unnecessary metadata lookups.
- Improved collection and title metadata refresh behavior so enhanced TMDB details are available when present.
- Updated the release pipeline to use Node.js 24-compatible Docker actions and cache multi-architecture builds.

### Fixed

- Fixed “More like this” and “Not interested” actions failing when optional form fields were absent or when cards were rendered outside recommendations.
- Fixed the start-page recommendation restore action so it uses a valid Server Action boundary in Next.js.
- Fixed stale or missing episode watch-state presentation and added localized watched-date copy in English, Swedish, and Dutch.

### Verification

- Verified with linting, strict TypeScript checking, the full Vitest suite, and a production build.
- The published release workflow builds and publishes tested `linux/amd64` and `linux/arm64` container images.

## [0.3.3] — Consistent discovery and responsive background work

### Added

- Added popular movie and series results to the Search page before a query is entered.
- Added responsive mobile search access from the application navigation and a clear-search control.
- Added denser discovery grids, responsive two-column mobile layouts, compact horizontal carousels, and a Library “Show more” flow.
- Added synchronized result counts, numbered pagination, loading skeletons, genre and rating filters, availability filtering, and sorting across discovery pages.
- Added Holiday, short-watch, unwatched, and highly rated viewing-intent options to Library browsing.
- Added shared More like this, Follow, Not interested, request, availability, rating, tooltip, and disabled-state behavior across media cards.
- Added shared page-introduction and filter-panel patterns across browsing, administration, and integration pages.
- Added Jellyfin synchronization totals to completion notifications, including libraries, titles, and users synchronized.

### Changed

- Standardized page heading sizes, filter ordering, collapsed-state behavior, action placement, submit labels, result counts, and responsive content widths.
- Improved title-detail browsing with synchronized related-media and people cards, bottom-aligned section controls, and horizontal scrolling.
- Changed persistent background progress feedback to dismissible, swipeable stacked toasts positioned away from mobile navigation.
- Manual Jellyfin and M3U Editor refreshes now run in the background so navigation remains available while work continues.
- M3U Editor refreshes are deduplicated in-process to avoid overlapping scans.
- Integration overview and provider settings now share the same page-introduction component while retaining their integration back links.

### Fixed

- Prevented mobile homepage overflow from oversized recent-activity titles and discovery cards.
- Prevented duplicate React keys in search results and kept filter state synchronized with URL parameters.
- Preserved filter panels when individual controls return to their defaults; only Clear collapses them.
- Corrected card action-footer sizing, alignment, dividers, button styling, rating-badge placement, and request loading states.
- Kept STRM/M3U controls hidden when the relevant integration or access is unavailable.
- Added localized fallback copy for historic Jellyfin notifications that predate synchronization totals.

### Verification

- CI verifies formatting, linting, strict type checking, tests, production builds, and Docker image builds for the release.

## [0.3.2] — Mobile discovery layout

### Fixed

- Search and Library now show two cards per row on mobile viewports, including the Search loading skeleton, while retaining responsive auto-fit layouts on larger screens

## [0.3.1] — Discovery and library refinements

### Added

- Responsive recommendation and discovery cards with compact media carousels, consistent action buttons, tooltips, follow controls, request loading states and toast feedback
- A denser Search experience with responsive results, synchronized numbered pagination, loading skeletons, clear-search controls, multi-select filters, rating and genre filters, and sorting options
- Denser responsive Library cards with source-aware rating badges and shared More like this, Not interested and Follow actions
- Combined Library filters, including multi-select genres and catalog-wide viewing options for Holiday, short watches, unwatched titles and highly rated titles

### Changed

- Library filter controls now match the Search experience and retain their expanded state until explicitly cleared
- Recommendation, Search, Library and title-card actions now share sizing, alignment, disabled and divider behavior

### Fixed

- Jellyfin user watch-state synchronization now refreshes correctly and avoids stale provider access assumptions
- AI profile refreshes and JSONB usage typing are restored and covered by repository tests
- Search and Library cards avoid duplicate React keys, keep filters in their URLs, and preserve consistent source-specific rating presentation

### Documentation and operations

- Updated the roadmap and contributor guidance to reflect shipped milestones
- Added CI checks and release automation for tested, versioned multi-architecture container images

## [0.3.0] — AI choice, library discovery and statistics

### Added

- OpenRouter as an alternative AI provider, with encrypted credentials, curated model choices, zero-data-retention routing, usage/cost tracking, and a configurable quiet period for recommendation refreshes
- A full Library page for browsing selected Jellyfin libraries, including search, genre, title type, availability, rating-provider, score, sort, and historical-item filters
- Normalized external ratings on title pages and in Library filters: Jellyfin community ratings, TMDB, and—when Radarr is configured—IMDb, Rotten Tomatoes, Metacritic, and Trakt
- Scheduled rating enrichment with on-demand refresh for stale title ratings
- Private user profiles with acquisition-request history and availability-derived completion status
- Temporary viewing-intent controls for tailoring the displayed recommendation inbox without changing a user's taste profile
- Admin statistics covering selected-library activity, most-watched titles, aggregate ratings, and recent viewing
- Private viewing and rating summaries on user profiles
- GitHub bug-report and feature-request forms with automatic `needs-triage` labeling
- Contributor and pull-request guidance for collaborators
- Docker image verification, formatting checks, and Prettier formatting in continuous integration
- Automatic multi-architecture `experimental` images for tested `develop` branch revisions

### Fixed

- Statistics now exclude archived items and libraries that administrators have not selected
- Recent activity queries use unambiguous title aliases
- Most-watched rankings deduplicate the same logical title across selected Jellyfin libraries

### Upgrade notes

- This release includes database migrations for recommendation refresh batching, historical-library indexing, and cached external ratings. Docker installations apply them automatically at startup; source installations should run `pnpm db:migrate` before starting the application.

## [0.2.0] — Automation, notifications and unified media experience

### Added

- Configurable automatic Jellyfin and M3U Editor scan schedules for administrators
- Private in-app notification inbox with completion and failure notifications
- Portable user data import/export and full-installation backup/restore
- General TMDB discovery for new users before enough taste signals are available
- Shared media cards with availability badges, feedback actions and request controls across recommendations, search and people pages
- React Aria dialogs, tooltips and popovers with accessible keyboard and viewport behavior

### Changed

- Recommendation and AI-profile progress now use a consistent top-right toast experience
- Availability states consistently distinguish library, STRM and pending STRM titles
- People-page filters update without a browser page reload, and title detail heroes have an integrated Back control
- User language selection is retained across sign-in and the dashboard greeting follows local time

### Upgrade notes

- Run the bundled database migration before starting the new version: `pnpm db:migrate`.
- Full restores require the same `CUED_ENCRYPTION_KEY` to reuse encrypted integration credentials.

## [0.1.1] — M3U Editor and STRM improvements

### Changed

- Simplified Docker Compose installation around two required secrets and sensible defaults
- Added configurable container UID/GID values so STRM files can retain existing host ownership
- Made Compose fail early when the database password or encryption key is missing
- Publish native `amd64` and `arm64` container images under the same release tags

### Fixed

- Fresh users without watch or rating signals no longer receive a failed recommendation refresh warning
- M3U Editor STRM files no longer embed Xtream credentials; playback uses the selected playlist UUID instead
- M3U Editor now retains discovered playlist names after saving the integration
- STRM requests now visibly wait for Jellyfin and update automatically when the library scan discovers the title
- Recommendation refresh now enforces one running run per user at the database level, closing a check-then-insert race
- Notification deliveries are now atomically claimed before sending, preventing duplicate delivery under concurrent dispatch

## [0.1.0] — Initial public release

Initial public release of Cued, a self-hosted media discovery and recommendation application.

### Included

- Jellyfin integration with full and incremental synchronization
- Per-user Jellyfin library access and watch history
- TMDB search, metadata, posters, people, cast, crew, and trailers
- Ratings, feedback, tags, exclusions, and date/time preferences
- Persistent personalized recommendations
- Optional AI-enhanced recommendations with configurable profiles
- Radarr and Sonarr request integration
- Per-user request approval policies
- Following movies, series, and people
- Notifications through configurable ntfy servers
- M3U Editor integration with multiple source variants and group selection
- Jellyfin-ready STRM file generation with optional automatic library refresh
- Background synchronization after STRM creation
- Docker Compose deployment with PostgreSQL persistence
- Versioned GHCR container publishing

### Container image

```text
ghcr.io/cuedapp/cued:0.1.0
```

The `latest` tag is also published. Pin the version tag or image digest for reproducible deployments.

### Upgrade notes

Back up the PostgreSQL volume and `CUED_ENCRYPTION_KEY` before upgrading. Database migrations run automatically when the container starts.
