import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, opendir, rename, unlink, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { safeMediaName } from "./strm-file-name";

export interface MoviePointer {
  relativePath: string;
  identity: string;
  streamUrl: string;
}

export interface MovieStagedPointer {
  relativePath: string;
  stagingId: string;
  identity: string;
}

export type MoviePointerState = { status: "missing" | "unsafe" } | { status: "present"; pointer: MoviePointer };
const maxPointerBytes = 8_192;
const singleLink = BigInt(1);
const publicationLinks = BigInt(2);
const stagingIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fileReadFlags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;

export class MoviePointerConflict extends Error {}
export class MovieStrmFiles {
  constructor(private readonly root: string) {}

  inspect(directory: string, tmdbId: number, canonicalTitle: string): Promise<MoviePointerState> {
    const suffix = ` [tmdbid-${tmdbId}]`;
    const fileSuffix = `${suffix}.strm`;
    // The old writer truncated the whole name, including this suffix. Match the
    // exact historical name, not an arbitrary title prefix.
    const legacyFolder = safeMediaName(`${safeMediaName(canonicalTitle)}${suffix}`).toWellFormed();
    const legacyFile = `${legacyFolder}.strm`;
    return inspectPointer(async () => {
      const segments = directorySegments(directory);
      return this.inDirectory(segments, false, async (movieRoot) => {
        let match: MoviePointer | undefined;
        const prefix = segments.join("/");
        for await (const entry of await opendir(fdPath(movieRoot))) {
          if (entry.name.endsWith(fileSuffix) || entry.name === legacyFile)
            throw new MoviePointerConflict("Unexpected flat movie STRM file");
          if (!entry.name.endsWith(suffix) && entry.name !== legacyFolder) continue;
          if (!entry.isDirectory()) throw new MoviePointerConflict("Unsafe movie STRM folder");
          const filename = `${entry.name}.strm`;
          if (Buffer.byteLength(filename) > 255) continue;
          const pointer = await this.inChild(movieRoot, entry.name, false, (folder) =>
            readPointer(`${prefix}/${entry.name}/${filename}`, fdPath(folder, filename)),
          );
          if (!pointer) continue;
          if (match) throw new MoviePointerConflict("Ambiguous movie STRM files");
          match = pointer;
        }
        return match;
      });
    });
  }

  inspectStored(relativePath: string): Promise<MoviePointerState> {
    return inspectPointer(() => {
      const segments = pointerSegments(relativePath);
      const filename = segments.pop()!;
      return this.inDirectory(segments, false, (parent) => readPointer(relativePath, fdPath(parent, filename)));
    });
  }

  async stage(relativePath: string, streamUrl: string): Promise<MovieStagedPointer> {
    const segments = pointerSegments(relativePath);
    segments.pop();
    const stagingId = randomUUID();
    const staged = await this.inDirectory(segments, true, async (parent) => {
      const temporary = await writeStagingFile(parent, stagingId, streamUrl, true);
      try {
        const pointer = await readPointer(relativePath, temporary);
        if (pointer?.streamUrl !== streamUrl) throw new MoviePointerConflict("Movie STRM staging file changed");
        await parent.sync();
        return { relativePath, stagingId, identity: pointer.identity };
      } catch (error) {
        await unlinkTemporary(temporary);
        throw error;
      }
    });
    if (!staged) throw new MoviePointerConflict("Movie STRM staging directory disappeared");
    return staged;
  }

  async publish(staged: MovieStagedPointer, previousIdentity?: string): Promise<MoviePointer> {
    const { relativePath, stagingId, identity } = staged;
    const segments = pointerSegments(relativePath);
    const filename = segments.pop()!;
    const stagingName = stagingFilename(stagingId);
    const published = await this.inDirectory(segments, false, async (parent) => {
      const target = fdPath(parent, filename);
      const temporary = fdPath(parent, stagingName);
      const current = await readPointer(relativePath, target, previousIdentity === undefined);
      if (current?.identity === identity) {
        if (!current.hasStagedLink) {
          await parent.sync();
          return current;
        }
        // A crash between link and unlink leaves two names for our staged inode.
        // Do not unlink anything unless both names still designate that inode.
        const sibling = await readPointer(relativePath, temporary, true);
        if (!sibling?.hasStagedLink || sibling.identity !== identity)
          throw new MoviePointerConflict("Unsafe movie STRM staging link");
        await unlink(temporary);
      } else {
        if (current?.hasStagedLink || current?.identity !== previousIdentity)
          throw new MoviePointerConflict("Movie STRM target changed before publication");
        if ((await readPointer(relativePath, temporary))?.identity !== identity)
          throw new MoviePointerConflict("Movie STRM staging file changed");
        if (current) {
          await verifyPointer(current, target);
          await rename(temporary, target);
        } else {
          try {
            await link(temporary, target);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST")
              throw new MoviePointerConflict("Movie STRM target already exists");
            throw error;
          }
          await unlink(temporary);
        }
      }
      await parent.sync();
      const pointer = await readPointer(relativePath, target);
      if (pointer?.identity !== identity) throw new MoviePointerConflict("Movie STRM changed after publication");
      return pointer;
    });
    if (!published) throw new MoviePointerConflict("Movie STRM publication directory disappeared");
    return published;
  }

  async discard(staged: MovieStagedPointer): Promise<void> {
    const segments = pointerSegments(staged.relativePath);
    segments.pop();
    const stagingName = stagingFilename(staged.stagingId);
    await this.inDirectory(segments, false, async (parent) => {
      const target = fdPath(parent, stagingName);
      const pointer = await readPointer(staged.relativePath, target);
      if (!pointer) return;
      if (pointer.identity !== staged.identity) throw new MoviePointerConflict("Movie STRM staging file changed");
      await unlink(target);
      await parent.sync();
    });
  }

  async remove(pointer: MoviePointer) {
    const segments = pointerSegments(pointer.relativePath);
    const filename = segments.pop()!;
    const removed = await this.inDirectory(segments, false, async (parent) => {
      const target = fdPath(parent, filename);
      await verifyPointer(pointer, target);
      await unlink(target);
      await parent.sync();
      return true;
    });
    if (!removed) throw new MoviePointerConflict("Movie STRM removal directory disappeared");
  }

  async rewriteUrls(
    directories: string[],
    transform: (streamUrl: string, fingerprint?: string) => string | undefined,
    trackedPaths?: ReadonlyMap<string, string | null>,
  ) {
    let rewritten = 0;
    const rewrite = async (directory: FileHandle, name: string, relativePath: string, fingerprint?: string) => {
      const target = fdPath(directory, name);
      const pointer = await readPointer(relativePath, target);
      if (!pointer) return;
      const next = transform(pointer.streamUrl, fingerprint);
      if (!next || next === pointer.streamUrl) return;
      await this.writeTemporary(directory, next, async (temporary) => {
        await verifyPointer(pointer, target);
        await rename(temporary, target);
      });
      rewritten++;
    };
    const visit = async (directory: FileHandle, relativeDirectory: string): Promise<void> => {
      for await (const entry of await opendir(fdPath(directory))) {
        const relativePath = `${relativeDirectory}/${entry.name}`;
        if (trackedPaths?.has(relativePath)) continue;
        try {
          if (entry.isDirectory()) {
            await this.inChild(directory, entry.name, false, (child) => visit(child, relativePath));
            continue;
          }
          if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".strm") continue;
          await rewrite(directory, entry.name, relativePath);
        } catch (error) {
          if (!(error instanceof MoviePointerConflict)) throw error;
        }
      }
    };
    if (trackedPaths) {
      // Stored paths are authoritative even after the configured directory moves.
      for (const [relativePath, fingerprint] of trackedPaths) {
        if (fingerprint === null) continue;
        try {
          const segments = pointerSegments(relativePath);
          const name = segments.pop()!;
          await this.inDirectory(segments, false, (directory) => rewrite(directory, name, relativePath, fingerprint));
        } catch (error) {
          if (!(error instanceof MoviePointerConflict)) throw error;
        }
      }
    }
    for (const directory of new Set(directories)) {
      const segments = directorySegments(directory);
      try {
        await this.inDirectory(segments, false, (root) => visit(root, segments.join("/")));
      } catch (error) {
        if (!(error instanceof MoviePointerConflict)) throw error;
      }
    }
    return rewritten;
  }

  private async writeTemporary(parent: FileHandle, streamUrl: string, publish: (temporary: string) => Promise<void>) {
    const temporary = await writeStagingFile(parent, randomUUID(), streamUrl, false);
    try {
      await publish(temporary);
    } finally {
      await unlinkTemporary(temporary);
    }
  }

  private async inDirectory<T>(
    segments: string[],
    create: boolean,
    run: (directory: FileHandle) => Promise<T>,
  ): Promise<T | undefined> {
    if (create) await mkdir(this.root, { recursive: true });
    const root = await openDirectory(this.root);
    if (!root) return undefined;
    const descend = (directory: FileHandle, index: number): Promise<T | undefined> => {
      const name = segments[index];
      if (name === undefined) return run(directory);
      return this.inChild(directory, name, create, (child) => descend(child, index + 1));
    };
    try {
      return await descend(root, 0);
    } finally {
      await root.close();
    }
  }

  private async inChild<T>(
    parent: FileHandle,
    name: string,
    create: boolean,
    run: (child: FileHandle) => Promise<T>,
  ): Promise<T | undefined> {
    const target = fdPath(parent, name);
    if (create) {
      try {
        await mkdir(target);
        await parent.sync();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    const child = await openDirectory(target);
    if (!child) return undefined;
    try {
      return await run(child);
    } finally {
      await child.close();
    }
  }
}

export function moviePointerPath(directory: string, tmdbId: number, canonicalTitle: string): string {
  const suffix = ` [tmdbid-${tmdbId}]`;
  let name = safeMediaName(canonicalTitle).slice(0, 180 - suffix.length);
  while (Buffer.byteLength(name) + suffix.length > 250) name = name.slice(0, -1);
  const folder = `${name.trimEnd().toWellFormed()}${suffix}`;
  return `${directorySegments(directory).join("/")}/${folder}/${folder}.strm`;
}

async function inspectPointer(scan: () => Promise<MoviePointer | undefined>): Promise<MoviePointerState> {
  try {
    const pointer = await scan();
    return pointer ? { status: "present", pointer } : { status: "missing" };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (error instanceof MoviePointerConflict || code === "EACCES" || code === "EPERM") return { status: "unsafe" };
    throw error;
  }
}

function stagingFilename(stagingId: string) {
  if (!stagingIdPattern.test(stagingId)) throw new MoviePointerConflict("Invalid movie STRM staging ID");
  return `.cued-${stagingId}.tmp`;
}

async function writeStagingFile(parent: FileHandle, stagingId: string, streamUrl: string, durable: boolean) {
  if (Buffer.byteLength(streamUrl) >= maxPointerBytes) throw new MoviePointerConflict("Movie STRM URL is too long");
  const target = fdPath(parent, stagingFilename(stagingId));
  const file = await open(target, "wx", 0o600);
  try {
    try {
      await file.writeFile(`${streamUrl}\n`, "utf8");
      if (durable) await file.sync();
    } finally {
      await file.close();
    }
    return target;
  } catch (error) {
    await unlinkTemporary(target);
    throw error;
  }
}

function unlinkTemporary(target: string) {
  return unlink(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

// Pin each real directory before traversing it; a swapped parent symlink cannot
// redirect a read, rename or unlink outside the STRM volume on Linux.
function fdPath(directory: FileHandle, name?: string) {
  return `/proc/self/fd/${directory.fd}${name === undefined ? "" : `/${name}`}`;
}

function directorySegments(relativePath: string, canonical = false) {
  const segments = relativePath.split("/");
  if (
    !segments[0] ||
    segments.some(
      (name) =>
        (!name && canonical) ||
        name === "." ||
        name === ".." ||
        name.includes("\\") ||
        name.includes("\0") ||
        Buffer.byteLength(name) > 255,
    )
  ) {
    throw new MoviePointerConflict("Invalid movie STRM path");
  }
  return !canonical && segments.includes("") ? segments.filter(Boolean) : segments;
}

function pointerSegments(relativePath: string) {
  const segments = directorySegments(relativePath, true);
  const filename = segments.at(-1);
  const folder = segments.at(-2);
  if (segments.length < 3 || filename !== `${folder}.strm`)
    throw new MoviePointerConflict("Invalid stored movie STRM path");
  return segments;
}

async function openDirectory(target: string) {
  try {
    return await open(target, directoryFlags);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return undefined;
    if (code === "ELOOP" || code === "ENOTDIR") throw new MoviePointerConflict("Unsafe movie STRM directory");
    throw error;
  }
}

async function readPointer(
  relativePath: string,
  target: string,
  allowStagedLink = false,
): Promise<(MoviePointer & { hasStagedLink?: true }) | undefined> {
  let file: FileHandle;
  try {
    file = await open(target, fileReadFlags);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return undefined;
    if (code === "ELOOP") throw new MoviePointerConflict("Unsafe movie STRM file");
    throw error;
  }
  try {
    const before = await file.stat({ bigint: true });
    const hasStagedLink = allowStagedLink && before.nlink === publicationLinks;
    if (!before.isFile() || (!hasStagedLink && before.nlink !== singleLink) || before.size > BigInt(maxPointerBytes)) {
      throw new MoviePointerConflict("Unsafe movie STRM file");
    }
    const data = Buffer.allocUnsafe(Number(before.size) + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (after.nlink !== before.nlink || BigInt(offset) !== before.size || before.mtimeNs !== after.mtimeNs) {
      throw new MoviePointerConflict("Movie STRM changed while being read");
    }
    const bytes = data.subarray(0, offset);
    const identity = createHash("sha256")
      .update(`${after.dev}:${after.ino}:${after.birthtimeNs}:${after.mtimeNs}:`)
      .update(bytes)
      .digest("hex");
    const pointer: MoviePointer & { hasStagedLink?: true } = {
      relativePath,
      identity,
      streamUrl: bytes.toString("utf8").trim(),
    };
    if (hasStagedLink) pointer.hasStagedLink = true;
    return pointer;
  } finally {
    await file.close();
  }
}

async function verifyPointer(pointer: MoviePointer, target: string) {
  if ((await readPointer(pointer.relativePath, target))?.identity !== pointer.identity) {
    throw new MoviePointerConflict("Movie STRM changed during the operation");
  }
}
