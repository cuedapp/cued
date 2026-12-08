import { createHash } from "node:crypto";
import type { M3uMediaType } from "./provider";

export function buildM3uEditorStreamUrl(
  baseUrl: string,
  type: M3uMediaType,
  username: string,
  playlistUuid: string,
  id: string,
  extension: string,
) {
  return `${baseUrl.replace(/\/+$/, "")}/${type}/${encodeURIComponent(username)}/${encodeURIComponent(playlistUuid)}/${encodeURIComponent(id)}.${encodeURIComponent(extension)}`;
}

export function movieStreamIdentity(value: string) {
  if (!/^https?:\/\//i.test(value) || /[\s\\?#]/.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return undefined;
  const segments = url.pathname.split("/");
  const [type, username, playlist, source] = segments.slice(-4);
  if (type !== "movie" || !username || !playlist || !source || !/^.+\.[^.]+$/.test(source)) return undefined;
  const scope = `${url.origin}${segments.slice(0, -4).join("/")}/movie/${playlist}`;
  // The settings flow can rewrite just the playback username. A copied volume
  // or username change does not change which provider, playlist and source it points to.
  return {
    scope,
    fingerprint: createHash("sha256").update(scope).update("/").update(source).digest("hex"),
  };
}
