import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MoviePointerConflict, MovieStrmFiles, moviePointerPath } from "./movie-strm-files";

const roots = new Set<string>();
const folder = "A Movie [tmdbid-42]";
const filename = `${folder}.strm`;
const original = "https://tv.example/movie/user/list/42.mkv";
const alternate = "https://tv.example/movie/user/list/420.mkv";
const relativePath = `movies/${folder}/${filename}`;

async function temporaryRoot() {
  const root = await mkdtemp(path.join(tmpdir(), "cued-movie-files-"));
  roots.add(root);
  return root;
}

async function seedPointer(root: string, relativePath: string, streamUrl: string) {
  const target = path.join(root, relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${streamUrl}\n`);
  return target;
}

afterEach(async () => {
  await Promise.all([...roots].map((root) => rm(root, { recursive: true, force: true })));
  roots.clear();
});

describe("movie pointer filesystem", () => {
  it("publishes only after staging and never clobbers a different inode at the exact target", async () => {
    const root = await temporaryRoot();
    const files = new MovieStrmFiles(root);
    const staged = await files.stage(relativePath, original);
    expect(await files.inspectStored(relativePath)).toEqual({ status: "missing" });
    const pointer = await files.publish(staged);
    const competing = await files.stage(relativePath, original);
    await expect(files.publish(competing)).rejects.toBeInstanceOf(MoviePointerConflict);
    await files.discard(competing);
    expect(await readFile(path.join(root, pointer.relativePath), "utf8")).toBe(`${original}\n`);
    expect(await readdir(path.join(root, "movies", folder))).toEqual([filename]);
  });

  it("resumes a create interrupted between link and unlink only when both names are the proven staged inode", async () => {
    const root = await temporaryRoot();
    const files = new MovieStrmFiles(root);
    const staged = await files.stage(relativePath, original);
    const target = path.join(root, relativePath);
    const sibling = path.join(path.dirname(target), `.cued-${staged.stagingId}.tmp`);
    const unexpected = `${sibling}.other`;
    await link(sibling, target);
    await rename(sibling, unexpected);
    const restarted = new MovieStrmFiles(root);
    await expect(restarted.publish(staged)).rejects.toBeInstanceOf(MoviePointerConflict);
    expect(await readFile(unexpected, "utf8")).toBe(`${original}\n`);
    await rename(unexpected, sibling);

    const pointer = await restarted.publish(staged);
    expect(pointer.identity).toBe(staged.identity);
    expect(await restarted.publish(staged)).toEqual(pointer);
    expect(await readdir(path.dirname(target))).toEqual([filename]);
  });

  it.each([
    ["A".repeat(176), "A".repeat(176) + " [tm"],
    ["B".repeat(190), "B".repeat(180)],
    ["C".repeat(179) + "💡", "C".repeat(179) + "\uFFFD"],
  ])("finds a truncated legacy name and rejects ambiguity with a tagged pointer", async (title, oldFolder) => {
    const root = await temporaryRoot();
    const files = new MovieStrmFiles(root);
    const legacy = `movies/${oldFolder}/${oldFolder}.strm`;
    const lookalike = `${oldFolder}-other`;
    await seedPointer(root, `movies/${lookalike}/${lookalike}.strm`, original);
    expect(await files.inspect("movies", 42, title)).toEqual({ status: "missing" });
    await seedPointer(root, legacy, original);
    expect(await files.inspect("movies", 42, title)).toMatchObject({
      status: "present",
      pointer: { relativePath: legacy, streamUrl: original },
    });
    await seedPointer(root, moviePointerPath("movies", 42, title), original);
    expect(await files.inspect("movies", 42, title)).toEqual({ status: "unsafe" });
  });

  it("reads, switches and removes the recorded pointer independently of a new movie directory", async () => {
    const root = await temporaryRoot();
    const files = new MovieStrmFiles(root);
    const stored = "old/movies/Previously Named [tmdbid-4/Previously Named [tmdbid-4.strm";
    const current = `new/movies/${folder}/${filename}`;
    const oldTarget = await seedPointer(root, stored, original);
    const newTarget = await seedPointer(root, current, original);
    expect(await files.inspect("new/movies", 42, "A Movie")).toMatchObject({
      status: "present",
      pointer: { relativePath: current },
    });
    const observed = await files.inspectStored(stored);
    expect(observed).toMatchObject({ status: "present", pointer: { relativePath: stored, streamUrl: original } });
    if (observed.status !== "present") throw new Error("Missing stored movie pointer");
    const staged = await files.stage(stored, alternate);
    const changed = await files.publish(staged, observed.pointer.identity);
    expect(await files.publish(staged, observed.pointer.identity)).toEqual(changed);
    expect(await readFile(oldTarget, "utf8")).toBe(`${alternate}\n`);
    await files.remove(changed);
    await expect(readFile(oldTarget)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(newTarget, "utf8")).toBe(`${original}\n`);
  });

  it("rejects absolute, traversing and noncanonical recorded paths without touching the actual file", async () => {
    const root = await temporaryRoot();
    const files = new MovieStrmFiles(root);
    const pointer = await seedPointer(root, relativePath, original);
    for (const invalid of [pointer, `../${path.basename(root)}/${relativePath}`, `movies//${folder}/${filename}`]) {
      expect(await files.inspectStored(invalid)).toEqual({ status: "unsafe" });
      await expect(files.stage(invalid, alternate)).rejects.toBeInstanceOf(MoviePointerConflict);
    }
    expect(await readFile(pointer, "utf8")).toBe(`${original}\n`);
  });

  it("does not follow a symlink at the configured directory or title folder", async () => {
    const root = await temporaryRoot();
    const outside = await temporaryRoot();
    const files = new MovieStrmFiles(root);
    await mkdir(path.join(outside, folder));
    const outsidePointer = path.join(outside, folder, filename);
    await writeFile(outsidePointer, original);
    await symlink(outside, path.join(root, "symlink-movies"), "dir");
    await mkdir(path.join(root, "movies"));
    await symlink(path.join(outside, folder), path.join(root, "movies", folder), "dir");
    for (const directory of ["movies", "symlink-movies"]) {
      expect(await files.inspect(directory, 42, "A Movie")).toEqual({ status: "unsafe" });
      const target = `${directory}/${folder}/${filename}`;
      expect(await files.inspectStored(target)).toEqual({ status: "unsafe" });
      await expect(files.stage(target, alternate)).rejects.toBeInstanceOf(MoviePointerConflict);
    }
    expect(await readFile(outsidePointer, "utf8")).toBe(original);
    expect(await readdir(path.join(outside, folder))).toEqual([filename]);
  });

  it("rejects directories and shared hard links at the pointer path", async () => {
    const root = await temporaryRoot();
    const files = new MovieStrmFiles(root);
    const linked = path.join(root, "movies", folder, filename);
    await mkdir(linked, { recursive: true });
    expect(await files.inspectStored(relativePath)).toEqual({ status: "unsafe" });
    await rm(linked, { recursive: true });
    const external = path.join(await temporaryRoot(), "original.strm");
    await writeFile(external, original);
    await link(external, linked);
    expect(await files.inspectStored(relativePath)).toEqual({ status: "unsafe" });
    expect(await readFile(external, "utf8")).toBe(original);
  });

  it("rechecks the observed inode before mutating when an exact-copy replacement occurs mid-operation", async () => {
    const root = await temporaryRoot();
    const files = new MovieStrmFiles(root);
    const pointer = await files.publish(await files.stage(relativePath, original));
    const staged = await files.stage(relativePath, alternate);
    const target = path.join(root, pointer.relativePath);
    const replacement = `${target}.replacement`;
    await writeFile(replacement, `${original}\n`);
    await rename(replacement, target);
    await expect(files.publish(staged, pointer.identity)).rejects.toBeInstanceOf(MoviePointerConflict);
    await expect(files.remove(pointer)).rejects.toBeInstanceOf(MoviePointerConflict);
    expect(await readFile(target, "utf8")).toBe(`${original}\n`);
  });
});
