/**
 * M13 Waves 1–6: Self-Contained Cloudflare Worker & SherERP Backend Type Contracts.
 *
 * Keeps root `package.json` / `package-lock.json` free of extra runtime type packages
 * while giving strict TypeScript modules under `src/` authoritative types for D1, R2,
 * Rate Limiters, Email/SMS notifications, Turnstile verification, Hono route registration,
 * verified Owner/Staff scopes, Staff RBAC permissions, Platform Admin routes, and Cron triggers.
 */

export interface D1QueryResultLike<TRow = Record<string, unknown>> {
  readonly results?: readonly TRow[];
  readonly success?: boolean;
  readonly meta?: { readonly changes?: number; readonly [key: string]: unknown };
}

export interface D1PreparedStatementLike {
  bind(...values: readonly unknown[]): D1PreparedStatementLike;
  first<TRow = Record<string, unknown>>(): Promise<TRow | null>;
  all<TRow = Record<string, unknown>>(): Promise<D1QueryResultLike<TRow>>;
  run(): Promise<{ readonly success?: boolean; readonly meta?: Record<string, unknown> }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch?<T = unknown>(statements: readonly D1PreparedStatementLike[]): Promise<readonly T[]>;
  exec?(query: string): Promise<unknown>;
}

export interface R2ObjectLike {
  readonly key?: string;
  readonly size?: number;
  readonly httpMetadata?: Record<string, string>;
  readonly customMetadata?: Record<string, string>;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}

export interface R2PutOptionsLike {
  readonly httpMetadata?: Record<string, string>;
  readonly customMetadata?: Record<string, string>;
}

export interface R2ListOptionsLike {
  readonly prefix?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface R2ListEntryLike {
  readonly key?: string;
  readonly size?: number;
  readonly customMetadata?: Record<string, string>;
}

export interface R2ListResultLike {
  readonly objects?: readonly R2ListEntryLike[];
  readonly truncated?: boolean;
  readonly cursor?: string;
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectLike | null>;
  put(
    key: string,
    value: Uint8Array | ArrayBuffer | string,
    options?: R2PutOptionsLike,
  ): Promise<unknown>;
  list(options?: R2ListOptionsLike): Promise<R2ListResultLike>;
  delete?(key: string): Promise<void>;
}

export interface RateLimitBindingLike {
  limit(options: { readonly key: string }): Promise<{ readonly success: boolean }>;
}

export interface NotificationWorkerEnv {
  readonly EMAIL_PROVIDER?: string;
  readonly EMAIL_FROM?: string;
  readonly EMAIL_FROM_NAME?: string;
  readonly BREVO_API_KEY?: string;
  readonly RESEND_API_KEY?: string;
  readonly SMS_PROVIDER?: string;
  readonly SMS_API_KEY?: string;
  readonly SMS_SENDER_ID?: string;
  readonly SMS_API_URL?: string;
  readonly [bindingKey: string]: unknown;
}

export interface ShopBootstrapMigrationSqlLike {
  readonly identitySql?: readonly string[];
  readonly schemaSql?: readonly string[];
  readonly upgradeSql?: readonly string[];
}

export interface OwnerWorkerEnv extends NotificationWorkerEnv {
  readonly CONTROL_DB?: D1DatabaseLike;
  readonly DEMO_DB?: D1DatabaseLike;
  readonly DEMO_SESSION_SECRET?: string;
  readonly SHOP_BOOTSTRAP_MIGRATION_SQL?: ShopBootstrapMigrationSqlLike;
  readonly PLATFORM_PILOT_DB?: D1DatabaseLike;
  readonly PILOT_SHOP_DB?: D1DatabaseLike;
  readonly PLATFORM_PILOT_SHOP_ID?: string;
  readonly PILOT_SHOP_ID?: string;
  readonly PILOT_SHOP_NAME?: string;
  readonly PLATFORM_PILOT_D1_ID?: string;
  readonly PLATFORM_PILOT_MARKER?: string;
  readonly PLATFORM_CLIENT_ID?: string;
  readonly PLATFORM_BOOTSTRAP_CODE?: string;
  readonly PLATFORM_BROWSER_SETUP?: string;
  readonly PLATFORM_FACTOR_ENCRYPTION_KEY?: string;
  readonly PLATFORM_OWNER_CLIENT_ID?: string;
  readonly PLATFORM_SIGNUP_APPROVALS_ENABLED?: string;
  readonly PLATFORM_OWNER_RECOVERY_ENABLED?: string;
  readonly PLATFORM_SAAS_CONTROL_ENABLED?: string;
  readonly PLATFORM_TOTP_SECRET?: string;
  readonly PLATFORM_FACTOR_VERSION?: string;
  readonly PLATFORM_HOSTED_PILOT_ENABLED?: string;
  readonly PLATFORM_HOSTED_SUPPORT_ENABLED?: string;
  readonly PLATFORM_HOSTED_SUPPORT_POOL_ENABLED?: string;
  readonly PLATFORM_HOSTED_SUPPORT_READY?: string;
  readonly PLATFORM_SHOP_RESERVATION_ENABLED?: string;
  readonly PLATFORM_SHOP_DIRECTORY_ENABLED?: string;
  readonly PLATFORM_LOCAL_PROVISIONING_ENABLED?: string;
  readonly PLATFORM_LOCAL_OWNER_READY_ENABLED?: string;
  readonly PLATFORM_PRIVATE_PROVISIONER_ENABLED?: string;
  readonly PLATFORM_HOSTED_D1_CREATE_APPROVED?: string;
  readonly PLATFORM_PROVISIONER_INTERNAL_KEY?: string;
  readonly PLATFORM_PRIVATE_PROVISIONER?: {
    fetch(request: Request): Promise<Response>;
  };
  readonly PLATFORM_LOCAL_SHOP_INVENTORY?: readonly unknown[];
  readonly PLATFORM_LOCAL_SHOP_MIGRATIONS?: readonly unknown[];
  readonly PLATFORM_LOCAL_SHOP_PROVIDER?: Record<string, unknown>;
  readonly PLATFORM_LOCAL_SHOP_SCHEMA_OVERLAY_VERIFIER?: (
    scope: Record<string, unknown>,
    checkpoint: { readonly receipts: readonly unknown[]; readonly schema: unknown },
  ) => Promise<boolean>;
  readonly OWNER_MULTI_SHOP_ROUTING_ENABLED?: string;
  readonly OWNER_ACTIVE_RELEASE_ROSTER?: unknown;
  readonly OWNER_RUNTIME_ACCOUNT_ID?: string;
  readonly OWNER_RUNTIME_CODE_SHA?: string;
  readonly OWNER_RUNTIME_VERSION_ID?: string;
  readonly OWNER_RUNTIME_CONTROL_DB_ID?: string;
  readonly TURNSTILE_SECRET?: string;
  readonly TURNSTILE_SITE_KEY?: string;
  readonly TURNSTILE_HOSTNAMES?: string;
  readonly D1_PROVISION_MODE?: string;
  readonly SHOP_POOL_INVENTORY?: string | readonly unknown[];
  readonly HISABIQ_SYNC_R2?: R2BucketLike;
  readonly R2_BACKUP_MASTER_KEY?: string;
  readonly OWNER_R2_BACKUP_ENABLED?: string;
  readonly OWNER_R2_BACKUP_RETENTION_DAYS?: string;
  readonly OWNER_DELTA_SYNC_ENABLED?: string;
  readonly OWNER_PORTAL_ENABLED?: string;
  readonly OWNER_WRITE_GRANTS_ENABLED?: string;
  readonly OWNER_GMAIL_SIGNUP_ENABLED?: string;
  readonly OWNER_LOGIN_ENABLED?: string;
  readonly OWNER_AUTH_ORIGIN?: string;
  readonly OWNER_CUSTOMERS_ENABLED?: string;
  readonly OWNER_PARTIES_ENABLED?: string;
  readonly OWNER_CLEAN_PRODUCTS_ENABLED?: string;
  readonly OWNER_CATALOG_ENABLED?: string;
  readonly OWNER_QUICK_PIN_ENABLED?: string;
  readonly OWNER_PUBLIC_SIGNUP_ENABLED?: string;
  readonly OWNER_STAFF_LOGIN_ENABLED?: string;
  readonly OWNER_STAFF_VENDORS_ENABLED?: string;
  readonly OWNER_IMPORT_DRAFTS_ENABLED?: string;
  readonly OWNER_PRODUCTS_MASTER_ENABLED?: string;
  readonly OWNER_WARRANTY_ENABLED?: string;
  readonly OWNER_MVP_PURCHASE_ENABLED?: string;
  readonly OWNER_MVP_POS_CASH_ENABLED?: string;
  readonly OWNER_POS_DRAFTS_ENABLED?: string;
  readonly OWNER_FULL_TRANSACTIONS_V2_ENABLED?: string;
  readonly OWNER_QUOTATIONS_CHEQUES_ENABLED?: string;
  readonly OWNER_RETURNS_EDITS_ENABLED?: string;
  readonly OWNER_BANK_ENABLED?: string;
  readonly OWNER_EXPENSE_FINANCE_ENABLED?: string;
  readonly OWNER_PARTY_COUNTER_ENABLED?: string;
  readonly OWNER_DELETE_ENGINE_ENABLED?: string;
  readonly OWNER_ANALYTICS_ENABLED?: string;
  readonly OWNER_AUDIT_ALERTS_ENABLED?: string;
  readonly OWNER_SETTINGS_ENABLED?: string;
  readonly OWNER_INVOICE_PROFILE_ENABLED?: string;
  readonly OWNER_UX_ANALYTICS_ENABLED?: string;
  readonly DEMO_UX_ANALYTICS_ENABLED?: string;
  readonly UX_CLARITY_PROJECT_ID?: string;
  readonly UX_POSTHOG_PUBLIC_KEY?: string;
  readonly UX_POSTHOG_HOST?: string;
  readonly OWNER_INGRESS?: RateLimitBindingLike;
  readonly OWNER_SIGNUP_INGRESS?: RateLimitBindingLike;
  readonly OWNER_OTP_LIMITER?: RateLimitBindingLike;
  readonly OWNER_SMS_LIMITER?: RateLimitBindingLike;
  readonly __TURNSTILE_FETCH_IMPL?: typeof fetch;
  readonly __EMAIL_FETCH_IMPL?: typeof fetch;
}

export interface VerifiedOwnerScope {
  readonly shopId: string;
  readonly databaseId?: string;
  readonly databaseMarker?: string;
  readonly shopDb: D1DatabaseLike;
}

export interface StaffModulePermissionEntry {
  readonly view?: boolean;
  readonly add?: boolean;
  readonly edit?: boolean;
  readonly delete?: boolean | string;
  readonly [action: string]: unknown;
}

export interface StaffPermissionMap {
  readonly all?: boolean;
  readonly [moduleKey: string]: boolean | StaffModulePermissionEntry | unknown;
}

export interface StaffSessionSnapshot {
  readonly authenticated?: boolean;
  readonly staffId?: string;
  readonly role?: string;
  readonly roleName?: string;
  readonly permissions?: readonly string[] | StaffPermissionMap | Record<string, unknown>;
  readonly [key: string]: unknown;
}

export interface VerifiedOwnerContext {
  readonly token?: string;
  readonly ownerSubject?: string;
  readonly isStaff?: boolean;
  readonly staffSession?: StaffSessionSnapshot | null;
  readonly scope?: VerifiedOwnerScope | null;
}

export interface WorkerExecutionContextLike {
  waitUntil?(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

export interface ScheduledControllerLike {
  readonly scheduledTime?: number;
  readonly cron?: string;
}

export interface HonoRouteRequestLike {
  readonly url: string;
  readonly method?: string;
  readonly path?: string;
  readonly raw?: Request;
  header(name: string): string | undefined;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
  param(name: string): string;
}

export interface HonoRouteContextLike<TEnv = OwnerWorkerEnv> {
  readonly env?: TEnv;
  readonly req: HonoRouteRequestLike;
  res?: Response;
  notFound(): Response;
  redirect?(location: string, status?: number): Response;
  header(name: string, value: string): void;
  json(body: unknown, status?: number): Response;
  body(
    data: Uint8Array | ArrayBuffer | string | null,
    status?: number,
    headers?: Record<string, string>,
  ): Response;
}

export type HonoRouteHandlerLike<TEnv = OwnerWorkerEnv> = (
  c: HonoRouteContextLike<TEnv>,
) => Response | Promise<Response>;

export type HonoRouteMiddlewareLike<TEnv = OwnerWorkerEnv> = (
  c: HonoRouteContextLike<TEnv>,
  next: () => Promise<void>,
) => Response | void | Promise<Response | void>;

export interface HonoRouteAppLike<TEnv = OwnerWorkerEnv> {
  use?(
    path: string,
    ...handlers: readonly HonoRouteMiddlewareLike<TEnv>[]
  ): unknown;
  get(
    path: string,
    ...handlers: readonly HonoRouteMiddlewareLike<TEnv>[]
  ): unknown;
  post(
    path: string,
    ...handlers: readonly HonoRouteMiddlewareLike<TEnv>[]
  ): unknown;
}

export interface OwnerRouteInstallerDeps<TEnv = OwnerWorkerEnv> {
  readonly protectLogin?: HonoRouteMiddlewareLike<TEnv>;
  readonly limitBody?: HonoRouteMiddlewareLike<TEnv>;
  readonly limitLogoBody?: HonoRouteMiddlewareLike<TEnv>;
  readonly currentOwnerContext?: (
    c: HonoRouteContextLike<TEnv>,
  ) => Promise<VerifiedOwnerContext | null>;
  readonly fetchImpl?: typeof fetch;
}

export interface PlatformAdminRouteInstallerDeps<TEnv = OwnerWorkerEnv> {
  readonly limitIngress?: HonoRouteMiddlewareLike<TEnv>;
  readonly limitBody?: HonoRouteMiddlewareLike<TEnv>;
  readonly sessionCookie?: string;
}
