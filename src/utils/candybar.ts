// The Candybar calls pj makes for itself (the daily update). Session cranks are crank's.

export interface CandybarRow {
  id: string;
  name: string;
  tags: string[];
  schedule: string;
  timezone: string;
  enabled: boolean;
  archived: boolean;
  description?: string;
}

export interface CandybarInvocation {
  trigger: string;
  result: string;
  startedAt: string;
  finishedAt?: string | null;
  exitCode?: number | null;
  errorMessage?: string | null;
}

export interface CandybarClient {
  list(): Promise<CandybarRow[]>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  invocations(id: string, limit: number): Promise<CandybarInvocation[]>;
}

function baseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.CANDYBAR_API_URL?.trim() || "http://127.0.0.1:8700").replace(/\/+$/, "");
}

export function candybarClient(base = baseUrl()): CandybarClient {
  const call = async (what: string, method: string, path: string, body?: unknown): Promise<unknown> => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`Candybar ${what} failed: HTTP ${response.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : undefined;
  };
  return {
    list: async () => (await call("list", "GET", "/candybars")) as CandybarRow[],
    setEnabled: async (id, enabled) => void (await call("enable", "POST", `/candybars/${id}/enabled`, { enabled })),
    invocations: async (id, limit) => ((await call("history", "GET", `/candybars/${id}/invocations?limit=${limit}`)) as { invocations?: CandybarInvocation[] }).invocations ?? [],
  };
}
