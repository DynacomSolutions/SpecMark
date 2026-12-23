import type { ProviderId } from "../contract.js";
export interface OAuthGuardInput {
    readonly provider: ProviderId | string;
    readonly model?: string;
    readonly authMode?: string;
    /** Additional authMode sources (e.g. camelCase/snake_case aliases or request + override). */
    readonly authModes?: readonly (string | undefined)[];
    /** Snake-case alias for authMode; checked alongside authMode and rejected on conflict. */
    readonly auth_mode?: string;
    readonly credentialType?: string;
    /** Snake-case alias for credentialType; checked alongside credentialType and rejected on conflict. */
    readonly credential_type?: string;
    /** Additional credentialType sources (e.g. both provider config and per-request). Rejects if ANY is disallowed or conflicts. */
    readonly credentialTypes?: readonly (string | undefined)[];
    readonly apiKey?: string;
    readonly baseUrl?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly unsafeAllowOAuthDirectHttp?: boolean;
}
export declare const OAUTH_TOKEN_PREFIXES: readonly ["sk-ant-oat", "sk-ant-ort", "ya29.", "aisg_", "oauth_", "oauth2_", "gho_", "ghu_", "ghs_", "ghr_", "1//"];
export declare function looksLikeOAuthCredential(rawValue: string | undefined): boolean;
/**
 * Hard P0 OAuth guard for direct HTTP adapters.
 * Rejects non-allowlisted authMode/credentialType values, conflicting aliases,
 * malformed/fragment base URLs, or OAuth credentials unless unsafeAllowOAuthDirectHttp === true.
 */
export declare function assertDirectHttpAllowed(input: OAuthGuardInput): void;
//# sourceMappingURL=oauth-guard.d.ts.map