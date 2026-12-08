"use client";
import { useEffect, useEffectEvent, useState } from "react";
import { CheckCircle2, Download, LoaderCircle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { Button as AriaButton, Tooltip, TooltipTrigger } from "react-aria-components";
import type { StrmCardAvailability } from "@/server/application/tmdb-metadata.service";
import { AppDialog } from "./app-dialog";
import { MovieStrmManagementButton } from "./movie-strm-management-button";
import { PendingRequestRemovalButton } from "./pending-request-removal-button";
import { mediaActionButtonVariants } from "./ui/media-action-button";

export interface RequestOptions {
  rootFolders: Array<{ id: number; path: string }>;
  profiles: Array<{ id: number; name: string }>;
  defaultRootFolderPath?: string;
  defaultProfileId?: number;
}
type Source = { id: string; title: string; groupName: string | null };

type RequestButtonProps = {
  type: "movie" | "series";
  tmdbId: number;
  compact?: boolean;
  iconOnly?: boolean;
  actionCell?: boolean;
  tooltip?: string;
  options?: RequestOptions;
  allowOptions?: boolean;
  arrAvailable?: boolean;
  strmAvailable?: boolean;
  strmAlreadyAvailable?: boolean;
  strmImportPending?: boolean;
  strmManageable?: boolean;
  onStrmAvailabilityChange?: (availability: StrmCardAvailability) => void;
  initialState?: "idle" | "pending" | "existing" | "available";
};

export function RequestButton(props: RequestButtonProps) {
  const router = useRouter();
  const [availabilityCheck, setAvailabilityCheck] = useState<"import" | "removal" | null>(null);
  const importPending = availabilityCheck === "import" || props.strmImportPending === true;
  return (
    <>
      {(importPending || availabilityCheck === "removal") && (
        <StrmImportPoller
          key={availabilityCheck === "removal" ? "removal" : "import"}
          type={props.type}
          tmdbId={props.tmdbId}
          onSettled={() => setAvailabilityCheck(null)}
          onAvailability={props.onStrmAvailabilityChange}
        />
      )}
      {props.actionCell && props.strmManageable ? (
        <MovieStrmManagementButton
          tmdbId={props.tmdbId}
          card
          onRemoved={props.onStrmAvailabilityChange ? () => setAvailabilityCheck("removal") : undefined}
        >
          {props.arrAvailable !== false && (
            <AcquisitionRequestButton
              type="movie"
              tmdbId={props.tmdbId}
              options={props.options}
              allowOptions={props.allowOptions}
              initialState={props.initialState}
              downloadCopy
            />
          )}
        </MovieStrmManagementButton>
      ) : (
        <AcquisitionRequestButton
          {...props}
          strmImportPending={!props.strmManageable && importPending}
          onStrmRequested={() => {
            setAvailabilityCheck("import");
            if (!props.onStrmAvailabilityChange) router.refresh();
          }}
        />
      )}
    </>
  );
}

export function StrmImportPoller({
  type,
  tmdbId,
  onSettled,
  onAvailability,
}: {
  type: RequestButtonProps["type"];
  tmdbId: number;
  onSettled?: () => void;
  onAvailability?: (availability: StrmCardAvailability) => void;
}) {
  const router = useRouter();
  const locale = useLocale();
  const needsAvailability = Boolean(onAvailability);
  const complete = useEffectEvent((availability: StrmCardAvailability | undefined) => {
    onSettled?.();
    if (availability && onAvailability) onAvailability(availability);
    else router.refresh();
  });
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ type, tmdbId: String(tmdbId), status: "import" });
    if (needsAvailability) params.set("locale", locale);
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const response = await fetch(`/api/requests/iptv?${params}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.ok) {
          const result = (await response.json()) as { pending?: boolean; availability?: StrmCardAvailability };
          if (!controller.signal.aborted && result.pending === false) {
            complete(result.availability);
            return;
          }
        }
      } catch {
        // Retry on the next poll.
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void check(), 5_000);
    };
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [locale, needsAvailability, tmdbId, type]);
  return null;
}

function AcquisitionRequestButton({
  type,
  tmdbId,
  compact = false,
  iconOnly = false,
  actionCell = false,
  tooltip,
  options,
  allowOptions = false,
  arrAvailable = true,
  strmAvailable = false,
  strmAlreadyAvailable = false,
  strmImportPending: importPending = false,
  initialState = "idle",
  downloadCopy = false,
  onStrmRequested,
}: RequestButtonProps & { downloadCopy?: boolean; onStrmRequested?: () => void }) {
  const t = useTranslations("MediaRequest");
  const locale = useLocale();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [localState, setLocalState] = useState<"idle" | "pending" | "requested" | "existing" | "available">(
    initialState,
  );
  const [canCancelPending, setCanCancelPending] = useState(false);
  useEffect(() => {
    if (localState !== "pending") return;
    let cancelled = false;
    void fetch(`/api/requests?type=${type}&tmdbId=${tmdbId}`, { cache: "no-store" })
      .then(async (response) => (response.ok ? ((await response.json()) as { canCancelPending?: boolean }) : undefined))
      .then((result) => {
        if (!cancelled) setCanCancelPending(Boolean(result?.canCancelPending));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [localState, tmdbId, type]);
  const [submitted, setSubmitted] = useState(false);
  const state = localState;
  const [dialogOpen, setDialogOpen] = useState(false);
  const [rootFolderPath, setRootFolderPath] = useState(
    options?.rootFolders.find((folder) => folder.path === options.defaultRootFolderPath)?.path ??
      options?.rootFolders[0]?.path,
  );
  const [qualityProfileId, setQualityProfileId] = useState(
    options?.profiles.find((profile) => profile.id === options.defaultProfileId)?.id ?? options?.profiles[0]?.id,
  );
  const [source, setSource] = useState<"arr" | "strm">(
    arrAvailable && (downloadCopy || initialState === "idle") ? "arr" : "strm",
  );
  const [sources, setSources] = useState<Source[]>([]);
  const [sourceId, setSourceId] = useState<string>();
  const [secondarySourceId, setSecondarySourceId] = useState<string>();
  const [loadingSources, setLoadingSources] = useState(false);
  async function openDialog() {
    setDialogOpen(true);
    if (!strmAvailable || sources.length) return;
    setLoadingSources(true);
    try {
      const response = await fetch(`/api/requests/iptv?type=${type}&tmdbId=${tmdbId}`, { cache: "no-store" });
      const result = (await response.json()) as { sources?: Source[]; error?: string };
      if (!response.ok || !result.sources?.length) throw new Error(result.error || t("sourcesFailed"));
      setSources(result.sources);
      setSourceId(result.sources[0]?.id);
      setSecondarySourceId(undefined);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("sourcesFailed"));
    } finally {
      setLoadingSources(false);
    }
  }
  async function submit() {
    setPending(true);
    const movieStrmRequest = source === "strm" && type === "movie";
    try {
      const response = await fetch(source === "strm" ? "/api/requests/iptv" : "/api/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type,
          tmdbId,
          ...(source === "strm"
            ? { sourceId, ...(type === "series" && secondarySourceId ? { secondarySourceId } : {}), locale }
            : allowOptions
              ? { rootFolderPath, qualityProfileId }
              : {}),
        }),
      });
      const result = (await response.json()) as {
        state?: "pending" | "requested" | "existing";
        files?: number;
        jellyfinRefresh?: "requested" | "disabled" | "failed";
        error?: string;
      };
      if (!response.ok || !result.state) throw new Error(result.error || t("failed"));
      setDialogOpen(false);
      if (source === "strm") {
        onStrmRequested?.();
        toast.success(t("strmCreated", { count: result.files ?? 0 }));
        if (result.jellyfinRefresh === "requested") toast.info(t("jellyfinRefreshRequested"));
        if (result.jellyfinRefresh === "failed") toast.warning(t("jellyfinRefreshFailed"));
        setSource(arrAvailable ? "arr" : "strm");
        return;
      }
      setLocalState(result.state);
      setSubmitted(true);
      toast.success(t(result.state));
      router.refresh();
    } catch (error) {
      toast.error(!movieStrmRequest && error instanceof Error ? error.message : t("failed"));
    } finally {
      setPending(false);
    }
  }
  const canRequestStrm = strmAvailable && !strmAlreadyAvailable && !importPending;
  const arrRequestable = arrAvailable && state === "idle";
  // A pending request must remain non-actionable; STRM availability should not
  // allow submitting a second request for the same title.
  const complete = state !== "idle";
  const optionsUnavailable =
    source === "arr" &&
    arrRequestable &&
    allowOptions &&
    (!options || options.rootFolders.length === 0 || options.profiles.length === 0);
  const needsDialog = canRequestStrm || strmAlreadyAvailable || (allowOptions && arrRequestable);
  const waiting = pending || importPending;
  const disabled = waiting || complete || (!strmAvailable && optionsUnavailable);
  const label = t(
    pending ? "requesting" : importPending ? "pending" : downloadCopy && state === "idle" ? "downloadCopy" : state,
  );
  const tooltipLabel = state === "idle" && !waiting ? (tooltip ?? label) : label;
  const button = (
    <AriaButton
      type="button"
      onPress={() => {
        if (waiting || complete || (!strmAvailable && optionsUnavailable)) return;
        return needsDialog ? void openDialog() : void submit();
      }}
      aria-disabled={disabled || undefined}
      aria-label={label}
      className={
        actionCell
          ? mediaActionButtonVariants({ intent: "primary" })
          : `${iconOnly ? "size-10 p-0" : compact ? "h-9 px-3 text-xs" : "h-11 px-4 text-sm"} inline-flex items-center justify-center gap-2 rounded-lg bg-primary font-semibold text-primary-foreground hover:bg-primary/90 ${disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`
      }
    >
      {waiting ? (
        <LoaderCircle className={`${actionCell ? "size-4.5 shrink-0" : "size-4"} animate-spin`} />
      ) : complete ? (
        <CheckCircle2 className={actionCell ? "size-4.5 shrink-0" : "size-4"} />
      ) : (
        <Download className={actionCell ? "size-4.5 shrink-0" : "size-4"} />
      )}
      {!iconOnly && !waiting && (!submitted || initialState !== "idle") && label}
    </AriaButton>
  );
  return (
    <>
      {state === "pending" && canCancelPending && !importPending ? (
        <PendingRequestRemovalButton
          type={type}
          tmdbId={tmdbId}
          iconOnly={iconOnly}
          compact={compact}
          actionCell={actionCell}
          onRemoved={() => setLocalState("idle")}
        />
      ) : tooltip || actionCell || iconOnly ? (
        <TooltipTrigger delay={500}>
          {button}
          <Tooltip
            placement="top"
            offset={8}
            containerPadding={12}
            className="z-100 max-w-52 rounded-md bg-foreground px-2.5 py-1.5 text-center text-xs font-semibold text-background shadow-xl"
          >
            {tooltipLabel}
          </Tooltip>
        </TooltipTrigger>
      ) : (
        button
      )}
      {importPending && !iconOnly && !actionCell && (
        <p className="mt-2 flex items-center gap-2 text-xs leading-5 text-amber-700 dark:text-amber-400" role="status">
          <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
          {t("jellyfinRefreshWaiting")}
        </p>
      )}
      {needsDialog && (
        <AppDialog isOpen={dialogOpen} onOpenChange={setDialogOpen} label={t("dialogTitle")}>
          <div className="p-6">
            <h2 className="font-display text-2xl font-semibold">{t("dialogTitle")}</h2>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">{t("dialogIntro")}</p>
            {arrRequestable && canRequestStrm && (
              <fieldset className="mt-6 grid gap-2">
                <legend className="mb-2 text-sm font-medium">{t("source")}</legend>
                <SourceChoice
                  checked={source === "arr"}
                  onChange={() => setSource("arr")}
                  title={t("sourceArr")}
                  help={t("sourceArrHelp")}
                />
                <SourceChoice
                  checked={source === "strm"}
                  onChange={() => setSource("strm")}
                  title={t("sourceStrm")}
                  help={t("sourceStrmHelp")}
                />
              </fieldset>
            )}
            {source === "arr" && strmAlreadyAvailable && (
              <div className="mt-6 rounded-xl border border-sky-500/30 bg-sky-500/10 p-4 text-sm leading-6 text-foreground">
                {t("strmAlreadyAvailable")}
              </div>
            )}
            {source === "strm" && (
              <div className="mt-6 space-y-4">
                <div className="rounded-xl border border-sky-500/25 bg-sky-500/8 p-4 text-sm leading-6 text-muted-foreground">
                  {t("strmExplanation")}
                </div>
                {loadingSources ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <LoaderCircle className="size-4 animate-spin" />
                    {t("loadingSources")}
                  </div>
                ) : (
                  sources.length > 0 && (
                    <>
                      <label className="grid gap-1.5 text-sm">
                        <span className="font-medium">
                          {type === "series" ? t("strmPrimarySource") : t("strmSource")}
                        </span>
                        <select
                          value={sourceId ?? ""}
                          onChange={(event) => {
                            const nextSourceId = event.target.value;
                            setSourceId(nextSourceId);
                            if (nextSourceId === secondarySourceId) setSecondarySourceId(undefined);
                          }}
                          className="h-10 min-w-0 cursor-pointer rounded-lg border border-input bg-background px-3 text-foreground"
                        >
                          {sources.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.groupName ? `${item.groupName} — ` : ""}
                              {item.title}
                            </option>
                          ))}
                        </select>
                        <span className="text-xs text-muted-foreground">{t("strmSourceHelp")}</span>
                      </label>
                      {type === "series" && sources.length > 1 && (
                        <label className="grid gap-1.5 text-sm">
                          <span className="font-medium">{t("strmSecondarySource")}</span>
                          <select
                            value={secondarySourceId ?? ""}
                            onChange={(event) => setSecondarySourceId(event.target.value || undefined)}
                            className="h-10 min-w-0 cursor-pointer rounded-lg border border-input bg-background px-3 text-foreground"
                          >
                            <option value="">{t("noStrmSecondarySource")}</option>
                            {sources
                              .filter((item) => item.id !== sourceId)
                              .map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.groupName ? `${item.groupName} — ` : ""}
                                  {item.title}
                                </option>
                              ))}
                          </select>
                          <span className="text-xs text-muted-foreground">{t("strmSourceMergeHelp")}</span>
                        </label>
                      )}
                    </>
                  )
                )}
              </div>
            )}
            {source === "arr" && allowOptions && options && (
              <div className="mt-6 grid gap-4">
                <label className="grid gap-1.5 text-sm">
                  <span className="font-medium">{t("rootFolder")}</span>
                  <select
                    required
                    value={rootFolderPath}
                    onChange={(event) => setRootFolderPath(event.target.value)}
                    className="h-10 min-w-0 cursor-pointer rounded-lg border border-input bg-background px-3 text-foreground"
                  >
                    {options.rootFolders.map((folder) => (
                      <option key={folder.id} value={folder.path}>
                        {folder.path}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1.5 text-sm">
                  <span className="font-medium">{t("profile")}</span>
                  <select
                    required
                    value={qualityProfileId}
                    onChange={(event) => setQualityProfileId(Number(event.target.value))}
                    className="h-10 min-w-0 cursor-pointer rounded-lg border border-input bg-background px-3 text-foreground"
                  >
                    {options.profiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setDialogOpen(false)}
                disabled={pending}
                className="h-10 cursor-pointer rounded-lg border border-border px-4 text-sm font-medium hover:bg-accent disabled:cursor-wait disabled:opacity-60"
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={
                  pending ||
                  optionsUnavailable ||
                  (source === "strm" && (!sourceId || loadingSources || secondarySourceId === sourceId))
                }
                className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:cursor-wait disabled:opacity-60"
              >
                {pending && <LoaderCircle className="size-4 animate-spin" />}
                {t(pending ? "requesting" : source === "strm" ? "confirmStrm" : "confirm")}
              </button>
            </div>
          </div>
        </AppDialog>
      )}
    </>
  );
}
function SourceChoice({
  checked,
  onChange,
  title,
  help,
}: {
  checked: boolean;
  onChange: () => void;
  title: string;
  help: string;
}) {
  return (
    <label className="flex cursor-pointer gap-3 rounded-xl border border-border p-4">
      <input type="radio" name="request-source" checked={checked} onChange={onChange} className="mt-1 accent-primary" />
      <span>
        <span className="block font-medium">{title}</span>
        <span className="mt-1 block text-xs text-muted-foreground">{help}</span>
      </span>
    </label>
  );
}
