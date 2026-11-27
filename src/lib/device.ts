/** iPhone and iPad (iPadOS reports a Mac with touch). */
export const IOS =
  typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

/**
 * A phone or tablet. On these the player is never routed through Web Audio (a
 * routed element can go silent when the screen locks or the page goes to the
 * background, on Android Chrome as on iPhone, and the music then stops after a
 * while), and fewer decrypted tracks are kept in memory (a backgrounded tab
 * that holds too much is the first one the phone ends).
 */
export const MOBILE = IOS || (typeof navigator !== "undefined" && /Android|Mobile|Tablet/i.test(navigator.userAgent));
