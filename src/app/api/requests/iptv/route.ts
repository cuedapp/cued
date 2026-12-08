import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/server/auth/session";
import { m3uEditorIntegrationService, tmdbMetadataService } from "@/server/application/services";
import { MovieStrmError } from "@/server/application/movie-strm.service";
import { logger } from "@/lib/logger";
import { isLocale } from "@/i18n/config";

const inputSchema = z
  .object({
    type: z.enum(["movie", "series"]),
    tmdbId: z.number().int().positive(),
    sourceId: z.string().uuid(),
    secondarySourceId: z.string().uuid().optional(),
    locale: z.string().refine(isLocale),
  })
  .superRefine((input, context) => {
    if (input.secondarySourceId && input.type !== "series") {
      context.addIssue({
        code: "custom",
        path: ["secondarySourceId"],
        message: "Secondary sources are only valid for series",
      });
    }
    if (input.sourceId === input.secondarySourceId) {
      context.addIssue({ code: "custom", path: ["secondarySourceId"], message: "Choose a different secondary source" });
    }
  });

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const parsed = z
    .object({ type: z.enum(["movie", "series"]), tmdbId: z.coerce.number().int().positive() })
    .safeParse({ type: url.searchParams.get("type"), tmdbId: url.searchParams.get("tmdbId") });
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  if (url.searchParams.get("status") === "import") {
    const { type, tmdbId } = parsed.data;
    const [titles, libraries] = await Promise.all([
      m3uEditorIntegrationService.getPendingTitles([{ type, id: tmdbId }]),
      m3uEditorIntegrationService.getAccessibleMappedLibraries(user.id),
    ]);
    const pending = libraries[type].size > 0 && titles.has(`${type}:${tmdbId}`);
    const locale = url.searchParams.get("locale");
    if (pending || !locale) return NextResponse.json({ pending });
    if (!isLocale(locale)) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    let title;
    try {
      title = await tmdbMetadataService.getTitle(user.id, type, tmdbId, locale);
    } catch {
      return NextResponse.json({ error: "availability_unavailable" }, { status: 503 });
    }
    const { available, strmAvailable, strmManageable, strmPending, m3uAvailable } = title;
    return NextResponse.json({
      pending: strmPending,
      availability: { available, strmAvailable, strmManageable, strmPending, m3uAvailable },
    });
  }
  const [sources, pending] = await Promise.all([
    m3uEditorIntegrationService.getSources(user.id, parsed.data.type, parsed.data.tmdbId),
    m3uEditorIntegrationService.getPendingTitles([{ type: parsed.data.type, id: parsed.data.tmdbId }]),
  ]);
  return NextResponse.json({ sources, pending: pending.has(`${parsed.data.type}:${parsed.data.tmdbId}`) });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = inputSchema.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const metadata = await tmdbMetadataService.getTitleMetadata(
      parsed.data.type,
      parsed.data.tmdbId,
      parsed.data.locale,
    );
    const result = await m3uEditorIntegrationService.createStrmRequest(
      user.id,
      parsed.data.type,
      parsed.data.tmdbId,
      parsed.data.sourceId,
      metadata.originalTitle,
      parsed.data.secondarySourceId,
      parsed.data.locale,
    );
    return NextResponse.json({ state: "requested", ...result });
  } catch (error) {
    if (parsed.data.type === "movie") {
      if (error instanceof MovieStrmError) {
        return NextResponse.json({ error: "movie_strm_request_failed" }, { status: error.status });
      }
      logger.error("Movie STRM request failed", { tmdbId: parsed.data.tmdbId });
      return NextResponse.json({ error: "movie_strm_request_failed" }, { status: 502 });
    }
    const message = error instanceof Error ? error.message : "IPTV request failed";
    logger.error("IPTV STRM request failed", {
      userId: user.id,
      mediaType: parsed.data.type,
      tmdbId: parsed.data.tmdbId,
      error: message,
    });
    return NextResponse.json(
      { error: message },
      {
        status:
          message.includes("access") || message.includes("unavailable")
            ? 403
            : message.includes("different secondary")
              ? 400
              : 502,
      },
    );
  }
}
