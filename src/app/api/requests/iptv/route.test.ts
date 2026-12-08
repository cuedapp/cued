import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getPendingTitles: vi.fn(),
  getAccessibleMappedLibraries: vi.fn(),
  getSources: vi.fn(),
  getTitle: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/server/auth/session", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/server/application/services", () => ({
  m3uEditorIntegrationService: mocks,
  tmdbMetadataService: mocks,
}));

const statusUrl = "https://cued.test/api/requests/iptv?type=movie&tmdbId=42&status=import&locale=sv";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getCurrentUser.mockResolvedValue({ id: "viewer" });
  mocks.getAccessibleMappedLibraries.mockResolvedValue({ movie: new Set(["movies"]), series: new Set() });
});

describe("GET STRM import status", () => {
  it("only loads scoped card availability after the job settles", async () => {
    mocks.getPendingTitles.mockResolvedValueOnce(new Set(["movie:42"])).mockResolvedValueOnce(new Set());
    const availability = {
      available: false,
      strmAvailable: false,
      strmManageable: true,
      strmPending: false,
      m3uAvailable: false,
    };
    mocks.getTitle.mockResolvedValue({ ...availability, title: "A movie", videos: [] });

    expect(await (await GET(new Request(statusUrl))).json()).toEqual({ pending: true });
    expect(mocks.getTitle).not.toHaveBeenCalled();
    expect(await (await GET(new Request(statusUrl))).json()).toEqual({ pending: false, availability });
    expect(mocks.getTitle).toHaveBeenCalledWith("viewer", "movie", 42, "sv");
    expect(mocks.getSources).not.toHaveBeenCalled();
  });

  it("keeps a settled card retryable when its availability cannot be loaded", async () => {
    mocks.getPendingTitles.mockResolvedValue(new Set());
    mocks.getTitle.mockRejectedValue(new Error("Provider unavailable"));
    expect((await GET(new Request(statusUrl))).status).toBe(503);
  });

  it("does not reveal a pending movie job to a user with only the series mapping", async () => {
    mocks.getAccessibleMappedLibraries.mockResolvedValue({ movie: new Set(), series: new Set(["shows"]) });
    mocks.getPendingTitles.mockResolvedValue(new Set(["movie:42"]));
    const url = new URL(statusUrl);
    url.searchParams.delete("locale");
    expect(await (await GET(new Request(url))).json()).toEqual({ pending: false });
  });
});
