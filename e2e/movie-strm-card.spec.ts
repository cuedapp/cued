import postgres from "postgres";
import { SecretEncryption } from "@/server/security/encryption";
import { expect, test } from "./fixtures";
import { e2eEncryptionKey, fakeMovie, fakeProviderBaseUrl, fakeUser } from "./support/constants.mjs";

test("an unverified STRM on a movie card leaves the separate Radarr request usable", async ({ page }) => {
  await page.goto("/en/login");
  await page.getByLabel("Username").fill(fakeUser.username);
  await page.getByLabel("Password").fill(fakeUser.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/en\/?$/);

  const databaseUrl = process.env.CUED_E2E_DATABASE_URL;
  if (!databaseUrl) throw new Error("CUED_E2E_DATABASE_URL is required");
  const database = postgres(databaseUrl, { max: 1 });
  try {
    const [library] = await database<{ id: string; integration_id: string }[]>`
      insert into media_libraries (integration_id, jellyfin_library_id, name, collection_type, selected)
      select id, 'e2e-unverified-streams', 'E2E unverified streams', 'movies', true
      from integrations where provider = 'jellyfin'
      returning id, integration_id
    `;
    await database`
      insert into user_library_access (user_id, library_id, accessible)
      select id, ${library!.id}, true from users where jellyfin_user_id = ${fakeUser.id}
    `;
    await database`
      insert into media_items (integration_id, jellyfin_item_id, jellyfin_library_id, kind, name, tmdb_id, raw)
      values (${library!.integration_id}, 'e2e-unverified-movie', 'e2e-unverified-streams', 'movie',
        ${fakeMovie.title}, ${fakeMovie.id}, '{}'::jsonb)
    `;
    const encryption = new SecretEncryption(e2eEncryptionKey);
    await database`
      insert into integrations (provider, base_url, encrypted_api_key, status, configuration)
      values
        ('m3u-editor', ${`${fakeProviderBaseUrl}/m3u`}, ${encryption.encrypt(fakeUser.password)}, 'healthy',
          ${JSON.stringify({ movieLibraryIds: [library!.id], seriesLibraryIds: [] })}::jsonb),
        ('radarr', ${`${fakeProviderBaseUrl}/radarr`}, ${encryption.encrypt("e2e-radarr-api-key")}, 'healthy',
          '{"rootFolderPath":"/e2e/movies","qualityProfileId":1}'::jsonb)
    `;
    await database`
      insert into acquisition_requests (user_id, media_type, tmdb_id)
      select id, 'movie', ${fakeMovie.id} from users where jellyfin_user_id = ${fakeUser.id}
    `;

    await page.goto("/en/search?q=E2E+Fixture");
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: fakeMovie.title }) });
    const manage = card.getByRole("button", { name: "Manage STRM", exact: true });
    await expect(card.getByRole("button", { name: "Remove request", exact: true })).toBeVisible();
    await expect(manage).toHaveCount(0);

    await database`update users set role = 'admin' where jellyfin_user_id = ${fakeUser.id}`;
    await page.reload();
    await manage.click();
    const management = page.getByRole("dialog", { name: "Manage STRM", exact: true });
    await expect(management.getByText("Cued cannot manage this STRM pointer.", { exact: false })).toBeVisible();
    await expect(management.getByRole("button", { name: /Adopt STRM|Change source|Remove STRM/ })).toHaveCount(0);

    await management.getByRole("button", { name: "Remove request", exact: true }).click();
    const confirmation = page.getByRole("dialog", { name: "Remove pending request?" });
    await confirmation.getByRole("button", { name: "Remove request", exact: true }).click();
    await expect(confirmation).toBeHidden();
    const pending = await database`select status from acquisition_requests where tmdb_id = ${fakeMovie.id}`;
    expect(pending).toEqual([]);

    await management.getByRole("button", { name: "Request a downloaded copy", exact: true }).click();
    const radarrRequest = page.getByRole("dialog", { name: "Request media", exact: true });
    await expect(radarrRequest.getByLabel("Root folder")).toHaveValue("/e2e/movies");
    await expect(radarrRequest.getByRole("button", { name: "Send request", exact: true })).toBeEnabled();
  } finally {
    await database.end();
  }
});
