import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import { movieStreamIdentity } from "@/server/integrations/m3u-editor/stream-url";
import { MovieStrmFiles } from "./movie-strm-files";

export interface StrmEntry {
  relativePath: string;
  streamUrl: string;
}

export interface ExistingStrmSeries {
  tmdbId: number;
  title: string;
  relativeDirectory: string;
  episodes: Array<{ seasonNumber: number; episodeNumber: number; relativePath: string }>;
}

export class StrmFileService {
  readonly movies: MovieStrmFiles;

  constructor(private readonly root: string) {
    this.movies = new MovieStrmFiles(root);
  }

  async reconcile(entries: StrmEntry[]) {
    const root = path.resolve(this.root);
    let added = 0;
    let updated = 0;
    for (const entry of entries) {
      const target = path.resolve(root, entry.relativePath);
      if (!target.startsWith(`${root}${path.sep}`)) throw new Error("Invalid STRM output path");
      const next = `${entry.streamUrl}\n`;
      let previous: string | undefined;
      try {
        previous = await readFile(target, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (previous === next) continue;
      await mkdir(path.dirname(target), { recursive: true });
      const temporary = `${target}.tmp`;
      await writeFile(temporary, next, { encoding: "utf8", mode: 0o600 });
      await rename(temporary, target);
      if (previous === undefined) added++;
      else updated++;
    }
    return { added, updated };
  }

  async listExistingSeries(directory: string): Promise<ExistingStrmSeries[]> {
    const root = path.resolve(this.root);
    const seriesRoot = path.resolve(root, directory);
    if (!seriesRoot.startsWith(`${root}${path.sep}`)) throw new Error("Invalid STRM output path");
    const folders = await readEntries(seriesRoot);
    const result: ExistingStrmSeries[] = [];
    for (const folder of folders) {
      if (!folder.isDirectory()) continue;
      const match = /^(.*) \[tmdbid-(\d+)\]$/.exec(folder.name);
      if (!match) continue;
      const tmdbId = Number(match[2]);
      if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0) continue;
      const relativeDirectory = path.posix.join(directory, folder.name);
      const episodes: ExistingStrmSeries["episodes"] = [];
      for (const season of await readEntries(path.join(seriesRoot, folder.name))) {
        if (!season.isDirectory()) continue;
        const seasonNumber = /^Season (\d+)$/.exec(season.name);
        if (!seasonNumber) continue;
        for (const file of await readEntries(path.join(seriesRoot, folder.name, season.name))) {
          if (!file.isFile() || path.extname(file.name).toLowerCase() !== ".strm") continue;
          const numbers = /S(\d+)E(\d+)/i.exec(file.name);
          if (!numbers || Number(numbers[1]) !== Number(seasonNumber[1])) continue;
          episodes.push({
            seasonNumber: Number(numbers[1]),
            episodeNumber: Number(numbers[2]),
            relativePath: path.posix.join(relativeDirectory, season.name, file.name),
          });
        }
      }
      if (episodes.length) result.push({ tmdbId, title: match[1]!, relativeDirectory, episodes });
    }
    return result;
  }

  async rewritePlaybackUsername(input: {
    directories: string[];
    baseUrl: string;
    playlistUuid: string;
    playbackUsername: string;
    trackedMoviePaths?: ReadonlyMap<string, string | null>;
  }) {
    const base = new URL(input.baseUrl);
    return this.movies.rewriteUrls(
      input.directories,
      (streamUrl, fingerprint) => {
        if (fingerprint !== undefined && movieStreamIdentity(streamUrl)?.fingerprint !== fingerprint) return undefined;
        return rewritePlaybackUrl(streamUrl, base, input.playlistUuid, input.playbackUsername);
      },
      input.trackedMoviePaths,
    );
  }
}

async function readEntries(directory: string): Promise<Dirent[]> {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

// M3U Editor may be hosted below a path prefix (e.g. https://host/m3u), so the base path must be stripped before reading the type/username/playlist segments.
function rewritePlaybackUrl(value: string, base: URL, playlistUuid: string, playbackUsername: string) {
  if (!/^https?:\/\//i.test(value) || /[\s\\?#]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    const basePath = base.pathname.replace(/\/+$/, "");
    if (url.origin !== base.origin || !url.pathname.startsWith(`${basePath}/`)) return undefined;
    const segments = url.pathname.slice(basePath.length).split("/");
    if (
      url.username ||
      url.password ||
      segments.length !== 5 ||
      !["movie", "series"].includes(segments[1] ?? "") ||
      !segments[2] ||
      segments[3] !== encodeURIComponent(playlistUuid) ||
      !segments[4]
    )
      return undefined;
    segments[2] = encodeURIComponent(playbackUsername);
    url.pathname = `${basePath}${segments.join("/")}`;
    return url.toString();
  } catch {
    return undefined;
  }
}
