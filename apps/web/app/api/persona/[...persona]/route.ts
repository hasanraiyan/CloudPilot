import { createPersonaHandler, type NextRouteContext } from "@personaai/adapters/nextjs/server";

const API_ORIGIN = (
  process.env.API_INTERNAL_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  "http://localhost:8000"
).replace(/\/+$/, "");

async function resolveCloudPilotUserId(req: Request): Promise<string | null> {
  const cookie = req.headers.get("cookie");
  if (!cookie) return null;

  try {
    const response = await fetch(`${API_ORIGIN}/api/v1/auth/me`, {
      method: "GET",
      headers: { cookie },
      cache: "no-store",
    });

    if (!response.ok) return null;
    const payload = (await response.json()) as { data?: { id?: string } };
    return payload.data?.id ?? null;
  } catch (error) {
    console.error("[Persona] Failed to resolve CloudPilot user:", error);
    return null;
  }
}

let cachedHandler: ReturnType<typeof createPersonaHandler> | null = null;

function getPersonaHandler() {
  if (cachedHandler) return cachedHandler;

  const baseUrl = process.env.PERSONA_BASE_URL;
  const credential = process.env.PERSONA_CREDENTIAL;
  if (!baseUrl || !credential) {
    return null;
  }

  cachedHandler = createPersonaHandler({
    baseUrl,
    credential,
    resolveUserFrom: async (req) => resolveCloudPilotUserId(req),
    forwardTraceparent: true,
    defaultEnvironment: "production",
    allowClientVersionSelection: true,
    selectVersion: async () => ({ environment: "production" }),
    capabilities: {
      messages: true,
    },
    logLevel: process.env.NODE_ENV === "production" ? "info" : "debug",
    mode: process.env.NODE_ENV === "production" ? "production" : "development",
  });

  return cachedHandler;
}

function unconfiguredResponse() {
  return Response.json(
    { error: "Persona AI is not configured (missing PERSONA_BASE_URL or PERSONA_CREDENTIAL)." },
    { status: 503 }
  );
}

export async function GET(req: Request, ctx: NextRouteContext) {
  const handler = getPersonaHandler();
  return handler ? handler.GET(req, ctx) : unconfiguredResponse();
}

export async function POST(req: Request, ctx: NextRouteContext) {
  const handler = getPersonaHandler();
  return handler ? handler.POST(req, ctx) : unconfiguredResponse();
}

export async function PUT(req: Request, ctx: NextRouteContext) {
  const handler = getPersonaHandler();
  return handler ? handler.PUT(req, ctx) : unconfiguredResponse();
}

export async function PATCH(req: Request, ctx: NextRouteContext) {
  const handler = getPersonaHandler();
  return handler ? handler.PATCH(req, ctx) : unconfiguredResponse();
}

export async function DELETE(req: Request, ctx: NextRouteContext) {
  const handler = getPersonaHandler();
  return handler ? handler.DELETE(req, ctx) : unconfiguredResponse();
}
