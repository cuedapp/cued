import { z } from "zod";
import { defaultLocale, isLocale } from "@/i18n/config";
import { logger } from "@/lib/logger";
import { MovieStrmError } from "@/server/application/movie-strm.service";
import { m3uEditorIntegrationService } from "@/server/application/services";
import { getCurrentUser } from "@/server/auth/session";

const tmdbIdSchema = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .transform(Number)
  .pipe(z.number().max(2_147_483_647));
const removeSchema = z.strictObject({ revision: z.string().regex(/^[a-f0-9]{64}$/) });
const changeSchema = removeSchema.extend({ sourceId: z.uuid() });

async function handle(request: Request, operation: "get" | "adopt" | "change" | "resume" | "remove") {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  const { searchParams } = new URL(request.url);
  const tmdbId = tmdbIdSchema.safeParse(searchParams.get("tmdbId"));
  if (!tmdbId.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const locale = searchParams.get("locale") ?? user.locale ?? defaultLocale;
  if (!isLocale(locale)) return Response.json({ error: "Invalid request" }, { status: 400 });
  try {
    switch (operation) {
      case "get":
        return Response.json(await m3uEditorIntegrationService.getMovieStrmManagement(user.id, tmdbId.data, locale));
      case "adopt":
        return Response.json(await m3uEditorIntegrationService.adoptMovieStrm(user.id, tmdbId.data, locale));
      case "change": {
        const body = changeSchema.safeParse(await request.json().catch(() => undefined));
        if (!body.success) return Response.json({ error: "Invalid request" }, { status: 400 });
        return Response.json(
          await m3uEditorIntegrationService.changeMovieStrmSource(
            user.id,
            tmdbId.data,
            body.data.sourceId,
            body.data.revision,
            locale,
          ),
        );
      }
      case "resume": {
        const body = z.strictObject({ revision: z.uuid() }).safeParse(await request.json().catch(() => undefined));
        if (!body.success) return Response.json({ error: "Invalid request" }, { status: 400 });
        return Response.json(
          await m3uEditorIntegrationService.resumeMovieStrm(user.id, tmdbId.data, body.data.revision, locale),
        );
      }
      case "remove": {
        const body = removeSchema.safeParse(await request.json().catch(() => undefined));
        if (!body.success) return Response.json({ error: "Invalid request" }, { status: 400 });
        return Response.json(
          await m3uEditorIntegrationService.removeMovieStrm(user.id, tmdbId.data, body.data.revision, locale),
        );
      }
    }
  } catch (error) {
    if (error instanceof MovieStrmError) {
      return Response.json({ error: "Movie STRM operation failed" }, { status: error.status });
    }
    logger.error("Movie STRM operation failed", { operation, tmdbId: tmdbId.data });
    return Response.json({ error: "Movie STRM operation failed" }, { status: 500 });
  }
}

export const GET = (request: Request) => handle(request, "get");
export const POST = (request: Request) => handle(request, "adopt");
export const PATCH = (request: Request) => handle(request, "change");
export const PUT = (request: Request) => handle(request, "resume");
export const DELETE = (request: Request) => handle(request, "remove");
