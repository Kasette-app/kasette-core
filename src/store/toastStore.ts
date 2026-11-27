"use client";

import { create } from "zustand";
import { useUi } from "./uiStore";

export type Toast = {
  id: number;
  kind: "info" | "success" | "error";
  title: string;
  body?: string;
  action?: { label: string; href: string };
};

type ToastState = {
  toasts: Toast[];
  push: (toast: Omit<Toast, "id">) => void;
  dismiss: (id: number) => void;
};

let nextId = 1;

export const useToasts = create<ToastState>()((set, get) => ({
  toasts: [],
  push: (toast) => {
    // Preference: informational toasts can be muted; errors, confirmations
    // and messages with an action always show.
    if (toast.kind === "info" && !toast.action && !useUi.getState().infoToasts) return;
    // The same message already on screen: not shown twice.
    if (get().toasts.some((t) => t.title === toast.title && t.body === toast.body)) return;
    const id = nextId++;
    set({ toasts: [...get().toasts.slice(-3), { ...toast, id }] });
    // A message with a button stays longer: time to read it and act.
    setTimeout(() => get().dismiss(id), toast.action ? 15000 : toast.kind === "error" ? 7000 : 5000);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export const toast = (t: Omit<Toast, "id">) => useToasts.getState().push(t);
