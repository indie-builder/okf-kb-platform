export {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  test,
} from "@e2e-dev/web";

export type JsonRecord = Record<string, unknown>;

const createdKbs: Array<{ baseUrl: string; kbId: string }> = [];

export function asObj(value: unknown): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Expected JSON object, got ${typeof value}`);
  }
  return value as JsonRecord;
}

export async function cleanupCreatedKbs() {
  for (const item of createdKbs.splice(0).reverse()) {
    await fetch(`${item.baseUrl}/api/v1/kbs/${item.kbId}`, {
      method: "DELETE",
    });
  }
}

export function createApi(baseUrl: string) {
  const request = async (
    method: "GET" | "POST" | "PUT" | "DELETE",
    pathname: string,
    body?: Record<string, unknown>,
  ) => {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers:
        body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`${method} ${pathname} failed (${res.status}): ${text}`);
    }
    return text ? asObj(JSON.parse(text)) : {};
  };

  return {
    get: (pathname: string) => request("GET", pathname),
    post: (pathname: string, body: Record<string, unknown>) =>
      request("POST", pathname, body),
    put: (pathname: string, body: Record<string, unknown>) =>
      request("PUT", pathname, body),
    async defaultWorkspaceId() {
      const data = await request("GET", "/api/v1/workspaces");
      const list = Array.isArray(data.workspaces) ? data.workspaces : [];
      const first = asObj(list[0]);
      return String(first.id);
    },
    async createKb(
      wsId: string,
      name: string,
      opts?: {
        description?: string;
        mode?: "docs" | "code" | "hybrid";
        language?: string;
      },
    ) {
      const data = await request("POST", `/api/v1/workspaces/${wsId}/kbs`, {
        name,
        description: opts?.description ?? name,
        mode: opts?.mode ?? "hybrid",
        language: opts?.language ?? "zh",
      });
      const kbId = String(asObj(data.kb).id);
      createdKbs.push({ baseUrl, kbId });
      return kbId;
    },
    async deleteKb(kbId: string) {
      await request("DELETE", `/api/v1/kbs/${kbId}`);
      const idx = createdKbs.findIndex(
        (item) => item.baseUrl === baseUrl && item.kbId === kbId,
      );
      if (idx !== -1) createdKbs.splice(idx, 1);
    },
    async putAndVerifyPage(kbId: string, pagePath: string, markdown: string) {
      await request("PUT", `/api/v1/kbs/${kbId}/pages/content`, {
        path: pagePath,
        markdown,
      });
      await request("POST", `/api/v1/kbs/${kbId}/pages/verify`, {
        page: pagePath,
      });
    },
    async createPublishedDomain(
      kbId: string,
      title: string,
      owner: string,
      body: string,
    ) {
      const res = await request("POST", `/api/v1/kbs/${kbId}/domains`, {
        title,
        owner,
        body,
      });
      const domainPath = String(asObj(res.page).path);
      await request("POST", `/api/v1/kbs/${kbId}/pages/verify`, {
        page: domainPath,
        publish: true,
      });
      return domainPath;
    },
    async createPublishedScenario(
      kbId: string,
      payload: Record<string, unknown>,
    ) {
      const res = await request(
        "POST",
        `/api/v1/kbs/${kbId}/scenarios`,
        payload,
      );
      const scenarioPath = String(asObj(res.page).path);
      await request("POST", `/api/v1/kbs/${kbId}/pages/verify`, {
        page: scenarioPath,
        publish: true,
      });
      return scenarioPath;
    },
  };
}
