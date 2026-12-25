/**
 * The Worker: guard() first, then one of two OAuthProvider instances, with or without Dynamic
 * Client Registration. The provider is passed in, so this module doesn't load the library and
 * can be tested under Node.
 */
import { guard, isDcrEnabled, type GuardEnv } from "./guard.js";

export interface Provider {
  fetch(request: Request, env: never, ctx: ExecutionContext): Promise<Response>;
}

/** The registration counter's RPC method; see registration-budget.ts. */
interface RegistrationBudgetStub {
  take(limit: number): Promise<boolean>;
}

export interface AppEnv extends GuardEnv {
  /** Most client registrations accepted per UTC day. */
  REGISTRATIONS_PER_DAY: string;
  REGISTRATION_BUDGET: { idFromName(name: string): unknown; get(id: never): RegistrationBudgetStub };
}

/** OAuthProvider options. CIMD is always on; DCR only when `dcr`, so the metadata matches. */
export function providerOptions<H>(dcr: boolean, handlers: { api: H; auth: H }) {
  return {
    apiRoute: "/mcp",
    apiHandler: handlers.api,
    defaultHandler: handlers.auth,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: ["tasks"],
    ...(dcr ? { clientRegistrationEndpoint: "/register" } : {}),
  };
}

export function createApp(makeProvider: (dcr: boolean) => Provider) {
  const providers = { withDcr: makeProvider(true), withoutDcr: makeProvider(false) };
  return {
    fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> {
      const provider = isDcrEnabled(env) ? providers.withDcr : providers.withoutDcr;
      const takeRegistration = () => {
        const budget = env.REGISTRATION_BUDGET;
        return budget.get(budget.idFromName("registrations") as never).take(Number(env.REGISTRATIONS_PER_DAY));
      };
      return guard(request, env, (forwarded) => provider.fetch(forwarded, env as never, ctx), { takeRegistration });
    },
  };
}
