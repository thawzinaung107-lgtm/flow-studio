import { queryOptions } from "@tanstack/react-query";
import { getApiKeys, getDashboard } from "./admin.functions";
import {
  getAccount,
  getBilling,
  getCatalog,
  listJobs,
  listLibrary,
  listPrompts,
} from "./studio.functions";

export const catalogQuery = queryOptions({
  queryKey: ["catalog"],
  queryFn: () => getCatalog(),
  staleTime: 30_000,
});
export const accountQuery = queryOptions({ queryKey: ["account"], queryFn: () => getAccount() });
export const jobsQuery = queryOptions({ queryKey: ["jobs"], queryFn: () => listJobs() });
export const libraryQuery = queryOptions({ queryKey: ["library"], queryFn: () => listLibrary() });
export const billingQuery = queryOptions({ queryKey: ["billing"], queryFn: () => getBilling() });
export const promptsQuery = queryOptions({ queryKey: ["prompts"], queryFn: () => listPrompts() });
export const dashboardQuery = queryOptions({
  queryKey: ["admin", "dashboard"],
  queryFn: () => getDashboard(),
});
/** Status only (source, last changed). The key itself is never fetched or cached. */
export const apiKeysQuery = queryOptions({
  queryKey: ["admin", "api-keys"],
  queryFn: () => getApiKeys(),
});
