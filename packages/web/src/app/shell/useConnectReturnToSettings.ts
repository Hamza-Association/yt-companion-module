import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { readConnectReturn } from "../../lib/connectReturn.js";

/**
 * Google sends the browser back to `/?connected=youtube` (or `?connect_error=…`) after a connect
 * started from Settings. This takes it on to the connection card, which shows the result once and
 * clears it from the address. The setup screen reads its own return before the dashboard exists.
 */
export function useConnectReturnToSettings(): void {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (pathname === "/settings") return;
    if (!readConnectReturn(new URL(search, "http://app.invalid/"))) return;
    navigate(`/settings${search}#youtube-connection`, { replace: true });
  }, [pathname, search, navigate]);
}
