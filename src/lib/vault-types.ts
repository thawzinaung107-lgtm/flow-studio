export type Provider = "topapi" | "jcsdo";
export type ProviderStatus = {
  provider: Provider;
  source: "vault" | "env" | "none" | "unavailable";
  enabled: boolean;
  updatedAt: string | null;
  canStore: boolean;
  lowBalance: number;
  maxCost: number | null;
  dailyLimit: number | null;
  spent: number;
  version: number;
};
export type VaultAction = {
  provider: Provider;
  version: number;
  action: "save" | "test" | "remove" | "settings";
  key?: string | undefined;
  enabled?: boolean | undefined;
  lowBalance?: number | undefined;
  maxCost?: number | null | undefined;
  dailyLimit?: number | null | undefined;
};
export type VaultResult = { ok: boolean; message: string; balance: number | null };
