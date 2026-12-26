/**
 * The way back: every row a load overwrites is on this machine first (cc-499).
 *
 * Before a batch is sent, the stored row of each award it changes goes to a gzip
 * file, with what the load is about to write, and so does the key of each award it
 * adds. The bytes are on the disk (fsync) before the statement goes. The loader
 * has read those rows already, so the database does no more work for it.
 * `scripts/usaspending-undo.mjs` reads the file and puts the rows back.
 *
 * ONE FILE A RUN, in UNDO_DIR, which is not a temp folder: a resumed run appends
 * to it. Every batch is a gzip member of its own, so the whole is one gzip file.
 * `<file>.idx` has a line a batch, the file's length after it, written when the
 * batch is on the disk. A kill in the middle leaves half a member and no line; its
 * statement was never sent, so the next open cuts it off. The undo walks the
 * batches from the last to the first, so a row two runs wrote ends at its oldest
 * version.
 *
 * If the disk cannot take the file the run fails before the statement goes.
 *
 * Lines, as JSON: a head at each open, `{undo, host, category, run, archives,
 * columns}`; then an award a line, `{k, was, now}` for a row that is changed and
 * `{k, now}` for one that is added, each a list of values in the order of
 * `columns`, as text.
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as zlib from "zlib";
import type { BulkCategory } from "./index";

export const UNDO_DIR = path.join(os.homedir(), "civitics-undo", "usaspending");
/** Under this much free space a load does not start. */
export const UNDO_MIN_FREE_BYTES = 3 * 1024 ** 3;

export interface UndoEntry {
  k:    string;
  /** The stored row; absent when the load adds it. */
  was?: Array<string | null>;
  now:  Array<string | null>;
}

export interface UndoHead {
  /** The database: the undo refuses another one. */
  host:     string;
  category: BulkCategory;
  /** When the run began, not this invocation of it. */
  run:      string;
  archives: string[];
  columns:  readonly string[];
}

/** What applyAwards needs of it. */
export interface UndoSink {
  append(entries: UndoEntry[]): void;
}

export class UndoFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UndoFileError";
  }
}

export function undoPath(dir: string, head: Pick<UndoHead, "host" | "category" | "run">): string {
  const host = head.host.replace(/[^A-Za-z0-9.-]+/g, "_");
  return path.join(dir, `${host}.${head.category}.${head.run.replace(/[-:]|\.\d+/g, "")}.undo.gz`);
}

export class UndoFile implements UndoSink {
  readonly path: string;
  /** Rows of this invocation. */
  kept  = 0;
  added = 0;
  private readonly fd:    number;
  private readonly idxFd: number;
  private length = 0;

  constructor(dir: string, head: UndoHead, freeBytes: (dir: string) => number = freeBytesOf) {
    this.path = undoPath(dir, head);
    fs.mkdirSync(dir, { recursive: true });
    const free = freeBytes(dir);
    if (free < UNDO_MIN_FREE_BYTES) {
      throw new UndoFileError(
        `The undo file needs room: ${(free / 1024 ** 3).toFixed(1)} GB free at ${dir}, under ${UNDO_MIN_FREE_BYTES / 1024 ** 3} GB. Nothing was written`,
      );
    }
    const idxPath = `${this.path}.idx`;
    const there = fs.existsSync(this.path);
    if (there && !fs.existsSync(idxPath)) {
      throw new UndoFileError(`${this.path} has no .idx beside it, so its last whole batch is not known. Nothing was written`);
    }
    const ends = there ? batchEnds(idxPath) : [];
    this.length = ends.at(-1) ?? 0;
    const size = there ? fs.statSync(this.path).size : 0;
    if (this.length > size) {
      throw new UndoFileError(`${this.path} is ${size} bytes and its .idx says ${this.length}. Nothing was written`);
    }
    // The .idx first: a file without one is refused, an .idx without a file is not.
    fs.writeFileSync(idxPath, ends.map((n) => `${n}\n`).join(""));
    this.idxFd = fs.openSync(idxPath, "a");
    this.fd = fs.openSync(this.path, there ? "r+" : "w+");
    if (size > this.length) fs.ftruncateSync(this.fd, this.length);
    this.write([JSON.stringify({ undo: 1, ...head })]);
  }

  append(entries: UndoEntry[]): void {
    if (entries.length === 0) return;
    this.write(entries.map((e) => JSON.stringify(e)));
    for (const e of entries) if (e.was) this.kept++; else this.added++;
  }

  get bytes(): number {
    return this.length;
  }

  close(): void {
    for (const fd of [this.fd, this.idxFd]) {
      try { fs.closeSync(fd); } catch { /* closed */ }
    }
  }

  private write(lines: string[]): void {
    const member = zlib.gzipSync(`${lines.join("\n")}\n`);
    try {
      writeWhole(this.fd, member, this.length);
      fs.fsyncSync(this.fd);
      fs.writeSync(this.idxFd, `${this.length + member.length}\n`);
      fs.fsyncSync(this.idxFd);
    } catch (err) {
      throw new UndoFileError(
        `The undo file could not be written (${err instanceof Error ? err.message : String(err)}): ${this.path}. The batch was not sent`,
      );
    }
    this.length += member.length;
  }
}

/** The file's length after each whole batch. Half a line at the end is no line. */
export function batchEnds(idxPath: string): number[] {
  return fs.readFileSync(idxPath, "utf8").split("\n").slice(0, -1).map(Number);
}

function writeWhole(fd: number, bytes: Buffer, at: number): void {
  let done = 0;
  while (done < bytes.length) done += fs.writeSync(fd, bytes, done, bytes.length - done, at + done);
}

function freeBytesOf(dir: string): number {
  const s = fs.statfsSync(dir);
  return s.bavail * s.bsize;
}
