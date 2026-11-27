import { describe, expect, it } from "vitest";
import { releaseReportHref, reportedRelease } from "./releaseReport";

const KEY = `release:${"a".repeat(64)}`;

describe("release report link", () => {
  it("puts the release key in the query string", () => {
    expect(releaseReportHref(KEY)).toBe(`/comite/?release=release%3A${"a".repeat(64)}#signaler`);
  });

  it("reads its own link back", () => {
    const href = releaseReportHref(KEY);
    const query = href.slice(href.indexOf("?"), href.indexOf("#"));
    expect(reportedRelease(query)).toBe(KEY);
  });

  it("ignores a key that is not a release payout key", () => {
    expect(reportedRelease("?release=artist:abc")).toBeUndefined();
    expect(reportedRelease(`?release=release:${"A".repeat(64)}`)).toBeUndefined();
    expect(reportedRelease(`?release=release:${"a".repeat(63)}`)).toBeUndefined();
    expect(reportedRelease("?release=%20")).toBeUndefined();
    expect(reportedRelease("?sortie=Brume")).toBeUndefined();
  });
});
