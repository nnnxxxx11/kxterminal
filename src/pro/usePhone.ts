import { useEffect, useState } from "react";

/** Phone-sized screen (the iOS app, or a narrow window): switches to the mobile layout. */
export const PHONE_QUERY = "(max-width: 700px)";

export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(PHONE_QUERY).matches);
  useEffect(() => {
    const m = window.matchMedia?.(PHONE_QUERY);
    if (!m) return;
    const on = () => setPhone(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return phone;
}
