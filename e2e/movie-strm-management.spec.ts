import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";
import { SecretEncryption } from "@/server/security/encryption";
import { expect, test } from "./fixtures";
import { e2eEncryptionKey, fakeMovie, fakeProviderBaseUrl, fakeUser } from "./support/constants.mjs";

const playlistUuid = "a1630f5e-2700-402e-ab1e-50e24f84bab3";
const providerUrl = `${fakeProviderBaseUrl}/m3u`;
const managedUrl = `/api/requests/iptv/movie?tmdbId=${fakeMovie.id}&locale=en`;
const movieUrl = `/en/title/movie/${fakeMovie.id}`;
const stream = (id: string) => `${providerUrl}/movie/admin/${playlistUuid}/${id}.mkv\n`;

test("an admin can change, remove and adopt a movie STRM from the title and its card", async ({ page }) => {
  test.slow();
  await page.goto("/en/login");
  await page.getByLabel("Username").fill(fakeUser.username);
  await page.getByLabel("Password").fill(fakeUser.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/en\/?$/);
  expect((await page.request.delete(managedUrl)).status()).toBe(403);

  const root = path.resolve(process.env.CI ? "/strm" : "data/strm");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "e2e-movie-"));
  const movieFolder = `${fakeMovie.title} [tmdbid-${fakeMovie.id}]`;
  const movieDirectory = path.join(directory, movieFolder);
  const pointer = path.join(movieDirectory, `${movieFolder}.strm`);
  const otherFile = path.join(movieDirectory, "keep.txt");
  try {
    const primarySourceId = await seedMovieSources(path.basename(directory));
    // Reject finalization after the live file is published, then recover through the real dialog.
    const database = postgres(process.env.CUED_E2E_DATABASE_URL!, { max: 1 });
    try {
      await database`alter table managed_strm_movies add constraint e2e_interrupt_finalize check (pending_write is not null)`;
      const request = await page.request.post("/api/requests/iptv", {
        data: { type: "movie", tmdbId: fakeMovie.id, locale: "en", sourceId: primarySourceId },
      });
      expect(request.status()).toBe(502);
    } finally {
      await database`alter table managed_strm_movies drop constraint if exists e2e_interrupt_finalize`;
      await database.end();
    }
    expect(await readFile(pointer, "utf8")).toBe(stream("101"));
    await writeFile(otherFile, "not a pointer");

    const manage = page.getByRole("button", { name: "Manage STRM", exact: true });
    const dialog = page.getByRole("dialog", { name: "Manage STRM" });
    await page.goto(movieUrl);
    await manage.click();
    await dialog.getByRole("button", { name: "Finish interrupted STRM write" }).click();
    await dialog.getByLabel("New stream source").selectOption({ label: "Secondary IPTV — Alternate movie source" });
    const [changed] = await Promise.all([
      page.waitForResponse(
        (response) => response.url().endsWith(managedUrl) && response.request().method() === "PATCH",
      ),
      dialog.getByRole("button", { name: "Change source", exact: true }).click(),
    ]);
    expect(changed.ok()).toBe(true);
    expect(await readFile(pointer, "utf8")).toBe(stream("102"));

    await page.goto("/en/search?q=E2E+Fixture");
    await expect(page.getByRole("heading", { name: fakeMovie.title, exact: true })).toBeVisible();
    await manage.click();
    await dialog.getByRole("button", { name: "Remove STRM", exact: true }).click();
    expect(await readFile(pointer, "utf8")).toBe(stream("102"));
    const snapshot = await (await page.request.get(managedUrl)).json();
    await expect(await page.request.delete(managedUrl, { data: { revision: snapshot.revision } })).toBeOK();
    await expect(
      await page.request.post("/api/requests/iptv", {
        data: { type: "movie", tmdbId: fakeMovie.id, locale: "en", sourceId: primarySourceId },
      }),
    ).toBeOK();
    const [stale] = await Promise.all([
      page.waitForResponse(
        (response) => response.url().endsWith(managedUrl) && response.request().method() === "DELETE",
      ),
      dialog.getByRole("button", { name: "Confirm removal", exact: true }).click(),
    ]);
    expect(stale.status()).toBe(409);
    expect(await readFile(pointer, "utf8")).toBe(stream("101"));
    await dialog.getByRole("button", { name: "Remove STRM", exact: true }).click();
    const [removed] = await Promise.all([
      page.waitForResponse(
        (response) => response.url().endsWith(managedUrl) && response.request().method() === "DELETE",
      ),
      dialog.getByRole("button", { name: "Confirm removal", exact: true }).click(),
    ]);
    expect(removed.ok()).toBe(true);
    await expect(stat(pointer)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(otherFile, "utf8")).toBe("not a pointer");
    await page.goto("/nl/requests");
    await expect(
      page.getByText("De STRM-verwijzing is verwijderd voordat Jellyfin deze importeerde.").first(),
    ).toBeVisible();

    await writeFile(pointer, stream("101"));
    await page.goto(movieUrl);
    await manage.click();
    await dialog.getByRole("button", { name: "Adopt STRM", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Remove STRM", exact: true })).toBeVisible();
    expect(await readFile(pointer, "utf8")).toBe(stream("101"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("movie STRM requests apply the active title locale's age rating", async ({ page }) => {
  const tmdbId = 424249;
  await page.goto("/en/login");
  await page.getByLabel("Username").fill(fakeUser.username);
  await page.getByLabel("Password").fill(fakeUser.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/en\/?$/);
  const root = path.resolve(process.env.CI ? "/strm" : "data/strm");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "e2e-rating-"));
  try {
    const sourceId = await seedMovieSources(path.basename(directory), tmdbId, 12);
    const request = (locale: string) =>
      page.request.post("/api/requests/iptv", {
        data: { type: "movie", tmdbId, sourceId, locale },
      });
    expect((await request("en")).status()).toBe(403);
    await expect(await request("sv")).toBeOK();
    await page.goto(`/nl/title/movie/${tmdbId}`);
    await expect(page.getByRole("heading", { name: "E2E Recommendation Fixture", exact: true }).first()).toBeVisible();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function seedMovieSources(
  movieDirectory: string,
  tmdbId: number = fakeMovie.id,
  maximumAge: number | null = null,
): Promise<string> {
  const databaseUrl = process.env.CUED_E2E_DATABASE_URL;
  if (!databaseUrl) throw new Error("CUED_E2E_DATABASE_URL is required");
  const database = postgres(databaseUrl, { max: 1 });
  try {
    await database`update users set role = 'admin', maximum_content_rating_age = ${maximumAge} where jellyfin_user_id = ${fakeUser.id}`;
    const [library] = await database<{ id: string }[]>`
      insert into media_libraries (integration_id, jellyfin_library_id, name, collection_type)
      select id, 'e2e-movie-library', 'E2E STRM movies', 'movies'
      from integrations where provider = 'jellyfin'
      returning id
    `;
    await database`
      insert into user_library_access (user_id, library_id, accessible)
      select id, ${library!.id}, true from users where jellyfin_user_id = ${fakeUser.id}
    `;
    const encryption = new SecretEncryption(e2eEncryptionKey);
    const config = {
      username: fakeUser.username,
      playbackUsername: "admin",
      playlistUuid,
      playlists: [{ uuid: playlistUuid, name: "E2E playlist" }],
      movieDirectory,
      movieLibraryIds: [library!.id],
      seriesLibraryIds: [],
      refreshJellyfin: false,
      syncIntervalMinutes: 0,
    };
    const [integration] = await database<{ id: string }[]>`
      insert into integrations (provider, base_url, encrypted_api_key, encrypted_api_token, status, configuration)
      values ('m3u-editor', ${providerUrl}, ${encryption.encrypt(fakeUser.password)},
        ${encryption.encrypt("e2e-api-token")}, 'healthy', ${JSON.stringify(config)}::jsonb)
      returning id
    `;
    const sources = await database<{ id: string; external_id: string }[]>`
      insert into external_media_availability (integration_id, media_type, tmdb_id, external_id, title, group_name)
      values
        (${integration!.id}, 'movie', ${tmdbId}, '101', ${fakeMovie.title}, 'Primary IPTV'),
        (${integration!.id}, 'movie', ${tmdbId}, '102', 'Alternate movie source', 'Secondary IPTV')
      returning id, external_id
    `;
    return sources.find((source) => source.external_id === "101")!.id;
  } finally {
    await database.end();
  }
}
