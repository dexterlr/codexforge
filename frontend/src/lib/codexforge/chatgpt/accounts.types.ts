export const CHATGPT_ACCOUNT_MAXIMUM_PROFILES = 3 as const;
export const CHATGPT_ACCOUNT_CALLBACK_PATH =
  "/api/codexforge/chatgpt/callback" as const;

export type ChatGPTAccountProfileStatus = Readonly<{
  profileId: string;
  displayLabel: string;
  maskedEmail: string | null;
  connected: boolean;
  active: boolean;
  planUsageEnabled: boolean;
  accessTokenExpiresAt: string | null;
  reauthorizationRequired: boolean;
}>;

export type ChatGPTAccountsStatus = Readonly<{
  hostId: string;
  maximumProfiles: typeof CHATGPT_ACCOUNT_MAXIMUM_PROFILES;
  activeProfileId: string | null;
  profiles: readonly ChatGPTAccountProfileStatus[];
}>;

export type ChatGPTAccountsMutationResult =
  | Readonly<{
      action: "begin";
      authorizationUrl: string;
      expiresAt: string;
    }>
  | Readonly<{
      action: "select" | "refresh";
      status: ChatGPTAccountsStatus;
    }>
  | Readonly<{
      action: "disconnect";
      status: ChatGPTAccountsStatus;
      revocationConfirmed: boolean;
    }>;
