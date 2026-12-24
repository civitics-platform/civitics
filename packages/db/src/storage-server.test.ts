/** FIX-1540 (cc-468) — the cache bucket's lister, over a faked client. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { listCacheObjects, type CacheObjectLister } from "./storage-server";

type Input = { Bucket?: string; Prefix?: string; ContinuationToken?: string };

function pages(list: { Contents?: { Key?: string; Size?: number }[]; IsTruncated?: boolean; NextContinuationToken?: string }[]) {
  const asked: Input[] = [];
  const client: CacheObjectLister = {
    send: async (command) => {
      asked.push(command.input);
      const page = list[asked.length - 1];
      if (page === undefined) throw new Error("AccessDenied");
      return { $metadata: {}, ...page };
    },
  };
  return { client, asked };
}

test("every page is read, in order, under the prefix", async () => {
  const { client, asked } = pages([
    { Contents: [{ Key: "ring/a", Size: 1 }, { Key: "ring/b" }], IsTruncated: true, NextContinuationToken: "t2" },
    { Contents: [{ Key: "ring/c", Size: 3 }], IsTruncated: false, NextContinuationToken: "ignored" },
  ]);
  assert.deepEqual(await listCacheObjects("ring/", client), [
    { key: "ring/a", bytes: 1 },
    { key: "ring/b", bytes: null },
    { key: "ring/c", bytes: 3 },
  ]);
  assert.deepEqual(asked.map((a) => [a.Prefix, a.ContinuationToken]), [["ring/", undefined], ["ring/", "t2"]]);
});

test("an empty prefix is an empty list; no client, or a page that fails, is null and never a short list", async (t) => {
  assert.deepEqual(await listCacheObjects("ring/", pages([{}]).client), []);
  assert.equal(await listCacheObjects("ring/", null), null);
  const warn = t.mock.method(console, "warn", () => undefined);
  const { client } = pages([{ Contents: [{ Key: "ring/a", Size: 1 }], IsTruncated: true, NextContinuationToken: "t2" }]);
  assert.equal(await listCacheObjects("ring/", client), null);
  assert.equal(warn.mock.callCount(), 1);
});
