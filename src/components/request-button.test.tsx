// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchResults } from "@/app/[locale]/(app)/search/search-results";
import { DiscoveryCard } from "./discovery-card";
import { RequestButton, StrmImportPoller } from "./request-button";

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), fetch: vi.fn<typeof fetch>() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("next-intl", () => ({ useLocale: () => "sv", useTranslations: () => (key: string) => key }));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
  useRouter: () => ({ refresh: mocks.refresh }),
}));

const revision = "a".repeat(64);
const managed = {
  status: "managed",
  revision,
  currentSourceId: "original",
  sources: [
    { id: "original", title: "Original", groupName: null },
    { id: "replacement", title: "Replacement", groupName: null },
  ],
};
const managementEndpoint = "/api/requests/iptv/movie?tmdbId=42&locale=sv";
const availabilityEndpoint = "/api/requests/iptv?type=movie&tmdbId=42&status=import&locale=sv";

async function clickButton(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("pending STRM imports", () => {
  it("keeps management and the Radarr control available while polling independently of the card actions", async () => {
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ pending: true }))
      .mockResolvedValueOnce(Response.json(managed))
      .mockResolvedValueOnce(Response.json({ pending: false }));
    const renderCard = (strmImportPending: boolean) => (
      <RequestButton
        type="movie"
        tmdbId={42}
        actionCell
        arrAvailable
        strmImportPending={strmImportPending}
        strmManageable
      />
    );
    const view = render(renderCard(true));
    await clickButton("title");
    expect(screen.getByRole("button", { name: "downloadCopy" }).getAttribute("aria-disabled")).toBeNull();

    expect(mocks.refresh).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
    view.rerender(renderCard(false));
    await clickButton("close");
    expect(screen.getByRole("button", { name: "title" })).toBeDefined();
  });

  it("refreshes a pending detail with no acquisition control and retries a failed check", async () => {
    mocks.fetch
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(Response.json({ pending: true }))
      .mockResolvedValueOnce(Response.json({ pending: false }));
    render(<StrmImportPoller type="movie" tmdbId={42} />);
    await act(async () => {});
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(mocks.refresh).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("updates a client-loaded card in place after import stops", async () => {
    const availability = {
      available: false,
      strmAvailable: true,
      strmManageable: true,
      strmPending: false,
      m3uAvailable: false,
    };
    mocks.fetch.mockResolvedValueOnce(Response.json({ pending: false, availability }));
    const updateCard = vi.fn();
    await act(async () => {
      render(
        <RequestButton
          type="movie"
          tmdbId={42}
          actionCell
          arrAvailable={false}
          strmManageable
          strmImportPending
          onStrmAvailabilityChange={updateCard}
        />,
      );
    });
    expect(updateCard).toHaveBeenCalledWith(availability);
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("movie STRM management", () => {
  const item = {
    id: 42,
    type: "movie" as const,
    title: "Movie",
    popularity: 0,
    rating: 0,
    overview: "",
    contentRatingAge: null,
    watched: false,
    partiallyWatched: false,
    available: false,
    strmAvailable: false,
    strmManageable: true,
    strmPending: false,
    m3uAvailable: false,
  };
  const options = {
    strmEnabled: true,
    requestable: { movie: false, series: false },
    requestOptions: { movie: { rootFolders: [], profiles: [] }, series: { rootFolders: [], profiles: [] } },
    allowRequestOptions: false,
  };

  it.each([
    {
      name: "Search",
      card: (
        <SearchResults
          {...options}
          items={[item]}
          locale="sv"
          query="movie"
          heading="Results"
          totalResults={1}
          totalPages={1}
          following={{}}
          requestStates={{}}
          initialFilters={{
            type: "all",
            availability: "all",
            watch: "all",
            rating: "all",
            genre: "all",
            decade: "all",
            sort: "relevance",
          }}
        />
      ),
    },
    {
      name: "Explore",
      card: (
        <DiscoveryCard
          item={item}
          options={options}
          locale="sv"
          dateFormat="yyyy-MM-dd"
          following={false}
          requestState="idle"
        />
      ),
    },
  ])(
    "closes after deletion and refreshes the $name card even if the first availability check fails",
    async ({ card }) => {
      mocks.fetch
        .mockResolvedValueOnce(Response.json(managed))
        .mockResolvedValueOnce(Response.json({ jellyfinRefresh: "requested" }))
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(
          Response.json({
            pending: false,
            availability: {
              available: false,
              strmAvailable: false,
              strmManageable: false,
              strmPending: false,
              m3uAvailable: true,
            },
          }),
        );
      render(card);

      await clickButton("title");
      await clickButton("remove");
      await clickButton("confirmRemove");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(mocks.fetch).toHaveBeenCalledWith(availabilityEndpoint, expect.objectContaining({ cache: "no-store" }));

      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(screen.queryByRole("button", { name: "title" })).toBeNull();
      expect(screen.getByRole("button", { name: "idle" }).getAttribute("aria-disabled")).toBeNull();
      expect(screen.getByRole("button", { name: "strmRequestable" })).toBeDefined();
      expect(mocks.refresh).not.toHaveBeenCalled();
    },
  );

  it("uses the current revision when changing sources and reloads it after a conflict", async () => {
    const newRevision = "b".repeat(64);
    mocks.fetch
      .mockResolvedValueOnce(Response.json(managed))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ ...managed, revision: newRevision }))
      .mockResolvedValueOnce(Response.json({ jellyfinRefresh: "requested" }))
      .mockResolvedValueOnce(Response.json({ ...managed, currentSourceId: "replacement" }));
    render(<RequestButton type="movie" tmdbId={42} actionCell strmManageable arrAvailable={false} />);
    await clickButton("title");

    fireEvent.change(screen.getByRole("combobox", { name: "newSource" }), { target: { value: "replacement" } });
    await clickButton("change");
    expect(mocks.fetch).toHaveBeenCalledWith(
      managementEndpoint,
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ sourceId: "replacement", revision }) }),
    );
    expect(screen.getByRole("alert").textContent).toBe("sourceChangeFailed");
    expect(screen.getByRole("button", { name: "change" }).hasAttribute("disabled")).toBe(true);

    fireEvent.change(screen.getByRole("combobox", { name: "newSource" }), { target: { value: "replacement" } });
    await clickButton("change");
    expect(mocks.fetch).toHaveBeenCalledWith(
      managementEndpoint,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ sourceId: "replacement", revision: newRevision }),
      }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
