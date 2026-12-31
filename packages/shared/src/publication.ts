import type { OkfPage } from "./okf.js";

export function publicationState(
  page: Pick<OkfPage, "status" | "isStale" | "staleAfterMs" | "supersededBy">,
) {
  const status = page.status?.trim().toLowerCase();
  if (
    page.supersededBy ||
    (status && status !== "stable" && status !== "draft")
  )
    return "historical";
  if (status === "draft") return "draft";
  if (
    page.isStale ||
    (page.staleAfterMs !== undefined && Date.now() >= page.staleAfterMs)
  )
    return "expired";
  return "current";
}
