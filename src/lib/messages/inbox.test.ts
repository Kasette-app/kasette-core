import { describe, expect, it } from "vitest";
import { type MessageKeys, createMessageKeys, seal } from "./crypto";
import { type MessagePost, buildInbox } from "./inbox";

describe("inbox", () => {
  it("rebuilds conversations, with requests and blocks", async () => {
    const [me, artist, stranger, spam] = (await Promise.all([1, 2, 3, 4].map(() => createMessageKeys()))) as [MessageKeys, MessageKeys, MessageKeys, MessageKeys];
    const keyPosts = [
      { owner: "me", pub: me.pub, at: 0 },
      { owner: "artist", pub: artist.pub, at: 0 },
      { owner: "stranger", pub: stranger.pub, at: 0 },
      { owner: "spam", pub: spam.pub, at: 0 },
    ];
    let n = 0;
    const post = async (from: string, priv: string, to: string, toPub: string, x: string): Promise<MessagePost> => ({
      txId: `t${++n}`,
      from,
      to,
      at: n,
      sealed: await seal(priv, toPub, JSON.stringify({ x, n: from })),
    });
    const posts = [
      await post("me", me.priv, "artist", artist.pub, "Bravo pour l'EP"),
      await post("artist", artist.priv, "me", me.pub, "Merci !"),
      await post("stranger", stranger.priv, "me", me.pub, "Collab ?"),
      await post("spam", spam.priv, "me", me.pub, "Achète mes jetons"),
      await post("artist", artist.priv, "stranger", stranger.pub, "pas pour moi"),
    ];
    const inbox = await buildInbox({ me: "me", keys: me, keyPosts, posts, accepted: new Set(), blocked: new Set(["spam"]) });
    expect(inbox.map((c) => [c.peer, c.request, c.messages.map((m) => m.text)])).toEqual([
      ["stranger", true, ["Collab ?"]],
      ["artist", false, ["Bravo pour l'EP", "Merci !"]],
    ]);
    expect(inbox[1]!.messages[0]!.mine).toBe(true);
    expect(inbox[1]!.name).toBe("artist");
  });
});
