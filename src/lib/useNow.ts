"use client";

import { useEffect, useState } from "react";
import { now, onClockChange } from "@/lib/kaspa/mock/clock";

/** Current time from the (mock) clock, refreshed periodically and on time travel. */
export function useNow(intervalMs = 30_000): number {
  const [value, setValue] = useState(() => now());
  useEffect(() => {
    const update = () => setValue(now());
    const timer = setInterval(update, intervalMs);
    const off = onClockChange(update);
    return () => {
      clearInterval(timer);
      off();
    };
  }, [intervalMs]);
  return value;
}
