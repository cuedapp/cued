import { beforeEach, describe, expect, it, vi } from "vitest";
import { MovieStrmError } from "@/server/application/movie-strm.service";
import { DELETE, GET, PATCH, POST, PUT } from "./route";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  logger: { error: vi.fn() },
  management: {
    getMovieStrmManagement: vi.fn(),
    resumeMovieStrm: vi.fn(),
    adoptMovieStrm: vi.fn(),
    changeMovieStrmSource: vi.fn(),
    removeMovieStrm: vi.fn(),
  },
}));
vi.mock("server-only", () => ({}));
vi.mock("@/server/auth/session", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/server/application/services", () => ({ m3uEditorIntegrationService: mocks.management }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

const sourceId = "a0f74a9d-bb80-416b-83c5-63284dd83254";
const revision = "a".repeat(64);

function request(method = "GET", tmdbId = "42", body?: unknown, locale = "sv") {
  return new Request(`https://cued.test/api/requests/iptv/movie?tmdbId=${tmdbId}&locale=${locale}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getCurrentUser.mockResolvedValue({ id: "operator", role: "admin" });
});

describe("movie STRM API", () => {
  it.each([
    ["GET", GET],
    ["POST", POST],
    ["PATCH", PATCH],
    ["PUT", PUT],
    ["DELETE", DELETE],
  ] as const)("rejects anonymous and non-admin %s calls before invoking management", async (method, handle) => {
    mocks.getCurrentUser.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ id: "viewer", role: "user" });
    expect((await handle(request(method))).status).toBe(401);
    expect((await handle(request(method))).status).toBe(403);
    for (const operation of Object.values(mocks.management)) expect(operation).not.toHaveBeenCalled();
  });

  it("round-trips the public management and refresh payloads", async () => {
    const sources = [{ id: sourceId, title: "A movie", groupName: "HD" }];
    const status = { status: "adoptable", revision: null, currentSourceId: sourceId, sources };
    const adopted = { ...status, status: "managed", revision };
    mocks.management.getMovieStrmManagement.mockResolvedValue(status);
    mocks.management.adoptMovieStrm.mockResolvedValue(adopted);
    mocks.management.changeMovieStrmSource.mockResolvedValue({ jellyfinRefresh: "requested" });
    mocks.management.removeMovieStrm.mockResolvedValue({ jellyfinRefresh: "disabled" });
    expect(await (await GET(request())).json()).toEqual(status);
    expect(await (await POST(request("POST"))).json()).toEqual(adopted);
    expect(await (await PATCH(request("PATCH", "42", { sourceId, revision }))).json()).toEqual({
      jellyfinRefresh: "requested",
    });
    expect(await (await DELETE(request("DELETE", "42", { revision }))).json()).toEqual({ jellyfinRefresh: "disabled" });
    expect(mocks.management.getMovieStrmManagement).toHaveBeenCalledWith("operator", 42, "sv");
    expect(mocks.management.adoptMovieStrm).toHaveBeenCalledWith("operator", 42, "sv");
    expect(mocks.management.changeMovieStrmSource).toHaveBeenCalledWith("operator", 42, sourceId, revision, "sv");
    expect(mocks.management.removeMovieStrm).toHaveBeenCalledWith("operator", 42, revision, "sv");
  });

  it("rejects malformed or out-of-range ids and client-supplied paths", async () => {
    for (const tmdbId of ["", "-1", "1e2", "2147483648"]) expect((await GET(request("GET", tmdbId))).status).toBe(400);
    expect((await GET(request("GET", "42", undefined, "invalid"))).status).toBe(400);
    expect((await PATCH(request("PATCH", "42", { sourceId }))).status).toBe(400);
    expect((await PATCH(request("PATCH", "42", { sourceId, revision, path: "/strm/movie.strm" }))).status).toBe(400);
    expect((await PATCH(request("PATCH", "42", { sourceId: "../pointer.strm" }))).status).toBe(400);
    for (const body of [undefined, {}, { revision: "wrong" }, { revision, path: "/strm/movie.strm" }]) {
      expect((await DELETE(request("DELETE", "42", body))).status).toBe(400);
    }
    expect(mocks.management.getMovieStrmManagement).not.toHaveBeenCalled();
    expect(mocks.management.changeMovieStrmSource).not.toHaveBeenCalled();
    expect(mocks.management.removeMovieStrm).not.toHaveBeenCalled();
  });

  it("reports a stale confirmation as a conflict so management can reload", async () => {
    mocks.management.removeMovieStrm.mockRejectedValue(new MovieStrmError(409));
    const response = await DELETE(request("DELETE", "42", { revision }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Movie STRM operation failed" });
  });

  it("returns only generic errors when permissions change or filesystem work fails", async () => {
    const hidden = `/strm/movie.strm https://provider.test/movie/user/${sourceId}/1.mkv`;
    mocks.management.removeMovieStrm
      .mockRejectedValueOnce(new MovieStrmError(403))
      .mockRejectedValueOnce(new Error(hidden));
    expect((await DELETE(request("DELETE", "42", { revision }))).status).toBe(403);
    const error = await DELETE(request("DELETE", "42", { revision }));
    expect(error.status).toBe(500);
    expect(await error.json()).toEqual({ error: "Movie STRM operation failed" });
    expect(mocks.logger.error).toHaveBeenCalledWith("Movie STRM operation failed", { operation: "remove", tmdbId: 42 });
  });
});
