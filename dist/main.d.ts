interface OidcSession {
    email: string;
    apiKey: string;
    expiresAt: number;
}
export declare function run(): Promise<void>;
export declare function exchangeOidcToken(appName: string): Promise<OidcSession>;
export declare function setAppConfig(email: string, apiKey: string, appName: string): Promise<void>;
export declare function waitForDeployment(email: string, apiKey: string, appName: string, sha: string, timeoutSeconds: number, session?: OidcSession): Promise<void>;
export {};
