"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Download, FileCog, LoaderCircle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Button as AriaButton } from "react-aria-components";
import { toast } from "sonner";
import { AppDialog } from "./app-dialog";
import { HoverTooltip } from "./hover-tooltip";
import { Button } from "./ui/button";
import { mediaActionButtonVariants } from "./ui/media-action-button";

type Source = { id: string; title: string; groupName: string | null };
type Management = {
  status: "managed" | "adoptable" | "interrupted" | "unavailable";
  revision: string | null;
  currentSourceId: string | null;
  sources: Source[];
};
type Mutation = "POST" | "PATCH" | "PUT" | "DELETE";

const mutationMessages = {
  POST: { success: "adopted", error: "adoptFailed" },
  PUT: { success: "resumed", error: "resumeFailed" },
  PATCH: { success: "sourceChanged", error: "sourceChangeFailed" },
  DELETE: { success: "removed", error: "removeFailed" },
} as const;

function sourceLabel(source: Source) {
  return source.groupName ? `${source.groupName} — ${source.title}` : source.title;
}

async function loadManagement(endpoint: string, signal?: AbortSignal): Promise<Management> {
  const response = await fetch(endpoint, { cache: "no-store", signal });
  if (!response.ok) throw new Error();
  return (await response.json()) as Management;
}

export function MovieStrmManagementButton({
  tmdbId,
  card = false,
  onRemoved,
  children,
}: {
  tmdbId: number;
  card?: boolean;
  onRemoved?: () => void;
  children?: ReactNode;
}) {
  const t = useTranslations("MovieStrmManagement");
  const [open, setOpen] = useState(false);

  return (
    <>
      {card ? (
        <HoverTooltip label={t("title")}>
          <AriaButton
            type="button"
            aria-label={t("title")}
            aria-haspopup="dialog"
            onPress={() => setOpen(true)}
            className={mediaActionButtonVariants({ intent: "primary" })}
          >
            <Download className="size-4.5 shrink-0" />
          </AriaButton>
        </HoverTooltip>
      ) : (
        <Button type="button" variant="outline" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <FileCog className="size-4" />
          {t("title")}
        </Button>
      )}
      {open && (
        <MovieStrmManagementDialog tmdbId={tmdbId} onClose={() => setOpen(false)} onRemoved={onRemoved}>
          {children}
        </MovieStrmManagementDialog>
      )}
    </>
  );
}

function MovieStrmManagementDialog({
  tmdbId,
  onClose,
  onRemoved,
  children,
}: {
  tmdbId: number;
  onClose: () => void;
  onRemoved?: () => void;
  children?: ReactNode;
}) {
  const t = useTranslations("MovieStrmManagement");
  const router = useRouter();
  const locale = useLocale();
  const endpoint = `/api/requests/iptv/movie?tmdbId=${tmdbId}&locale=${locale}`;
  const [result, setResult] = useState<Management | "error" | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [confirmingRevision, setConfirmingRevision] = useState<string | null>(null);
  const [mutation, setMutation] = useState<Mutation | null>(null);
  const [failedMutation, setFailedMutation] = useState<Mutation | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void loadManagement(endpoint, controller.signal)
      .then((management) => {
        if (!controller.signal.aborted) setResult(management);
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult("error");
      });
    return () => controller.abort();
  }, [endpoint]);

  async function mutate(
    ...[method, body]:
      ["POST"] | ["PATCH", { sourceId: string; revision: string }] | ["PUT" | "DELETE", { revision: string }]
  ) {
    setMutation(method);
    setFailedMutation(null);
    try {
      const response = await fetch(endpoint, {
        method,
        ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      if (response.status === 409) {
        setConfirmingRevision(null);
        setSelectedSourceId("");
        setResult(await loadManagement(endpoint).catch(() => "error" as const));
        router.refresh();
      }
      if (!response.ok) throw new Error();

      if (method === "POST") {
        setResult((await response.json()) as Management);
      } else {
        const { jellyfinRefresh } = (await response.json()) as { jellyfinRefresh: "requested" | "disabled" | "failed" };
        if (jellyfinRefresh === "failed") toast.warning(t("refreshFailed"));
        else toast.info(t(jellyfinRefresh === "requested" ? "refreshRequested" : "refreshDisabled"));
        if (method === "PATCH" || method === "PUT") {
          setResult(await loadManagement(endpoint).catch(() => "error" as const));
          setSelectedSourceId("");
        }
      }
      toast.success(t(mutationMessages[method].success));
      if (method === "DELETE") {
        onClose();
        if (onRemoved) {
          onRemoved();
          return;
        }
      }
      router.refresh();
    } catch {
      setFailedMutation(method);
    } finally {
      setMutation(null);
    }
  }

  const management = result === "error" ? null : result;
  const revision = management?.revision;
  const currentSource = management?.sources.find((source) => source.id === management.currentSourceId);
  const alternatives =
    management?.status === "managed"
      ? management.sources.filter((source) => source.id !== management.currentSourceId)
      : undefined;

  return (
    <AppDialog isOpen onOpenChange={(open) => !open && !mutation && onClose()} label={t("title")}>
      <div className="max-h-[calc(100dvh-2rem)] space-y-5 overflow-y-auto p-6">
        <h2 className="font-display text-2xl font-semibold">{t("title")}</h2>
        {result === null && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />
            {t("loading")}
          </p>
        )}
        {result === "error" && (
          <p role="alert" className="text-sm text-destructive">
            {t("loadFailed")}
          </p>
        )}
        {management?.status === "unavailable" && <p className="text-sm text-muted-foreground">{t("unavailable")}</p>}
        {management?.status === "interrupted" && (
          <Button
            type="button"
            disabled={Boolean(mutation)}
            onClick={() => void mutate("PUT", { revision: management.revision! })}
          >
            {t("resume")}
          </Button>
        )}
        {(management?.status === "managed" || management?.status === "adoptable") && (
          <p className="text-sm text-muted-foreground">
            {t("currentSource")}{" "}
            <span className="font-medium text-foreground">
              {currentSource ? sourceLabel(currentSource) : t("unknownSource")}
            </span>
          </p>
        )}
        {management?.status === "adoptable" && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{t("adoptExplanation")}</p>
            <Button type="button" disabled={Boolean(mutation)} onClick={() => void mutate("POST")}>
              {t("adopt")}
            </Button>
          </div>
        )}
        {management?.status === "managed" &&
          (confirmingRevision ? (
            <div className="space-y-3 rounded-lg border border-destructive/50 p-4">
              <p className="text-sm text-foreground">{t("removeExplanation")}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  autoFocus
                  disabled={Boolean(mutation)}
                  onClick={() => {
                    setConfirmingRevision(null);
                    setFailedMutation(null);
                  }}
                >
                  {t("cancel")}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={Boolean(mutation)}
                  onClick={() => void mutate("DELETE", { revision: confirmingRevision })}
                >
                  {t("confirmRemove")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {alternatives?.length ? (
                <label className="grid gap-1.5 text-sm font-medium">
                  {t("newSource")}
                  <select
                    value={selectedSourceId}
                    disabled={Boolean(mutation)}
                    onChange={(event) => setSelectedSourceId(event.target.value)}
                    className="h-10 min-w-0 cursor-pointer rounded-lg border border-input bg-background px-3 text-foreground"
                  >
                    <option value="">{t("chooseSource")}</option>
                    {alternatives.map((source) => (
                      <option key={source.id} value={source.id}>
                        {sourceLabel(source)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="text-sm text-muted-foreground">{t("noAlternatives")}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {Boolean(alternatives?.length) && revision && (
                  <Button
                    type="button"
                    disabled={!selectedSourceId || Boolean(mutation)}
                    onClick={() => void mutate("PATCH", { sourceId: selectedSourceId, revision })}
                  >
                    {t("change")}
                  </Button>
                )}
                {management.revision && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={Boolean(mutation)}
                    onClick={() => {
                      setConfirmingRevision(management.revision);
                      setFailedMutation(null);
                    }}
                  >
                    {t("remove")}
                  </Button>
                )}
              </div>
            </div>
          ))}
        {mutation && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />
            {t("working")}
          </p>
        )}
        {failedMutation && (
          <p role="alert" className="text-sm text-destructive">
            {t(mutationMessages[failedMutation].error)}
          </p>
        )}
        {children && (
          <div inert={Boolean(mutation)} className="space-y-2 border-t border-border pt-4">
            <h3 className="text-sm font-medium">{t("downloadedCopy")}</h3>
            {children}
          </div>
        )}
        <div className="flex justify-end">
          <Button type="button" variant="ghost" disabled={Boolean(mutation)} onClick={onClose}>
            {t("close")}
          </Button>
        </div>
      </div>
    </AppDialog>
  );
}
