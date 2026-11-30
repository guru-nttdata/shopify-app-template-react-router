import type { LoaderFunctionArgs } from "react-router";

import { getIdentityPublicJwk } from "../services/identity-assertion.server";

/** Public verification key for the AgenticAI Token Exchange; never exposes a private key. */
export async function loader(_: LoaderFunctionArgs) {
  try {
    return Response.json(
      { keys: [await getIdentityPublicJwk()] },
      { headers: { "Cache-Control": "public, max-age=300", "Content-Type": "application/json; charset=utf-8" } },
    );
  } catch (error) {
    console.info(JSON.stringify({ event: "agenticai.jwks_failed", reason: error instanceof Error ? error.name : "unknown" }));
    return Response.json({ error: "jwks_unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
