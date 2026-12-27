export function buildOpenApiSpec(serverUrl = "http://localhost:3100") {
  const errorResponse = {
    description: "Standard error envelope",
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/StandardErrorEnvelope" },
      },
    },
  };

  return {
    openapi: "3.1.0",
    info: {
      title: "OKF-KB Platform API",
      version: "0.1.0",
      description:
        "Enterprise Open Knowledge Format (OKF v0.3) Knowledge Base Platform HTTP REST & Remote Streamable HTTP MCP API.",
    },
    servers: [{ url: serverUrl }],
    security: [{ cookieAuth: [] }, { bearerAuth: [] }, { apiKeyAuth: [] }],
    tags: [
      { name: "Health", description: "Liveness, readiness, and API docs" },
      {
        name: "Auth",
        description:
          "First-run setup, email/password login, session lifecycle, invitations & user profile",
      },
      {
        name: "Admin",
        description: "Platform administrator user management",
      },
      {
        name: "Workspaces",
        description:
          "Multi-tenant workspaces, invitations, RBAC, scoped API keys & audit logs",
      },
      { name: "Knowledge Bases", description: "OKF v0.3 knowledge bases" },
      {
        name: "OKF Pages",
        description:
          "Git-versioned OKF pages, history, diff, rollback, graph, claims & export",
      },
      {
        name: "Sources & Compile",
        description:
          "Document/Git/URL/Feishu/Notion ingestion and async agentic compilation",
      },
      {
        name: "External Sync",
        description:
          "Pluggable external platform connectors (GitHub, GitLab, Feishu, Lark & custom plugins) with incremental sync-to-OKF compilation",
      },
      {
        name: "Retrieval & Q&A",
        description:
          "OKF H2 section BM25 + CJK trigram / hybrid vector + rerank search, exact section read & Claude Agent SDK Q&A",
      },
      {
        name: "MCP",
        description:
          "Remote Streamable HTTP Model Context Protocol endpoint (21 tools with agent, read, and full profiles, 4 resources, and 5 prompts)",
      },
    ],
    components: {
      securitySchemes: {
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: "okf_session",
        },
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "Session Token or API Key",
        },
        apiKeyAuth: {
          type: "apiKey",
          in: "header",
          name: "X-API-Key",
        },
      },
      schemas: {
        ErrorCode: {
          type: "string",
          enum: [
            "bad_request",
            "validation_error",
            "unauthorized",
            "forbidden",
            "not_found",
            "conflict",
            "payload_too_large",
            "unprocessable_entity",
            "rate_limited",
            "bad_gateway",
            "service_unavailable",
            "gateway_timeout",
            "internal_error",
          ],
        },
        StandardErrorEnvelope: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: { $ref: "#/components/schemas/ErrorCode" },
                message: { type: "string" },
                requestId: { type: "string" },
                traceId: { type: "string" },
                details: {},
              },
            },
          },
        },
        PaginationMeta: {
          type: "object",
          required: [
            "page",
            "pageSize",
            "total",
            "totalPages",
            "hasNext",
            "hasPrev",
            "nextCursor",
          ],
          properties: {
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
            total: { type: "integer", minimum: 0 },
            totalPages: { type: "integer", minimum: 0 },
            hasNext: { type: "boolean" },
            hasPrev: { type: "boolean" },
            nextCursor: { type: ["string", "null"] },
          },
        },
        HealthCheckStatus: {
          type: "object",
          required: ["ok"],
          properties: {
            ok: { type: "boolean" },
            configured: { type: "boolean" },
            latencyMs: { type: "number" },
            url: { type: "string" },
            detail: { type: "string" },
          },
        },
        HealthReadyResponse: {
          type: "object",
          required: [
            "status",
            "runtime",
            "role",
            "storageMode",
            "version",
            "checks",
          ],
          properties: {
            status: { type: "string", enum: ["ok", "degraded"] },
            runtime: { type: "string", const: "bun" },
            role: { type: "string", enum: ["all", "api", "worker"] },
            storageMode: { type: "string", enum: ["sqlite", "postgres"] },
            version: { type: "string" },
            checks: {
              type: "object",
              properties: {
                database: { $ref: "#/components/schemas/HealthCheckStatus" },
                redis: { $ref: "#/components/schemas/HealthCheckStatus" },
                docreader: { $ref: "#/components/schemas/HealthCheckStatus" },
              },
            },
            capabilities: {
              type: "object",
              required: ["hybridSearch", "rerank"],
              properties: {
                hybridSearch: { type: "boolean" },
                rerank: { type: "boolean" },
                embeddingModel: { type: "string" },
              },
            },
          },
        },
        AuditLog: {
          type: "object",
          required: [
            "id",
            "workspaceId",
            "actorKeyId",
            "actorRole",
            "action",
            "resourceType",
            "resourceId",
            "requestId",
            "metadata",
            "createdAt",
          ],
          properties: {
            id: { type: "string" },
            workspaceId: { type: "string" },
            actorKeyId: { type: ["string", "null"] },
            actorUserId: { type: ["string", "null"] },
            actorEmail: { type: ["string", "null"] },
            authType: {
              type: "string",
              enum: ["session", "api_key", "dev_fallback", "system"],
            },
            actorRole: {
              type: "string",
              enum: ["owner", "admin", "editor", "viewer"],
            },
            action: { type: "string" },
            resourceType: { type: "string" },
            resourceId: { type: ["string", "null"] },
            requestId: { type: ["string", "null"] },
            traceId: { type: ["string", "null"] },
            metadata: { type: "object", additionalProperties: true },
            createdAt: { type: "string", format: "date-time" },
          },
        },
        User: {
          type: "object",
          required: [
            "id",
            "email",
            "name",
            "systemRole",
            "status",
            "createdAt",
            "updatedAt",
          ],
          properties: {
            id: { type: "string" },
            email: { type: "string", format: "email" },
            name: { type: "string" },
            avatarUrl: { type: ["string", "null"] },
            systemRole: { type: "string", enum: ["platform_admin", "user"] },
            status: { type: "string", enum: ["active", "disabled"] },
            lastLoginAt: { type: ["string", "null"] },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },
        WorkspaceInvitation: {
          type: "object",
          required: [
            "id",
            "workspaceId",
            "email",
            "role",
            "expiresAt",
            "createdAt",
          ],
          properties: {
            id: { type: "string" },
            workspaceId: { type: "string" },
            email: { type: "string", format: "email" },
            role: { type: "string", enum: ["admin", "editor", "viewer"] },
            invitedByUserId: { type: ["string", "null"] },
            expiresAt: { type: "string", format: "date-time" },
            acceptedAt: { type: ["string", "null"] },
            revokedAt: { type: ["string", "null"] },
            createdAt: { type: "string", format: "date-time" },
          },
        },
        Workspace: {
          type: "object",
          required: ["id", "slug", "name", "createdAt", "updatedAt"],
          properties: {
            id: { type: "string" },
            slug: { type: "string" },
            name: { type: "string" },
            description: { type: "string" },
            createdAt: { type: "string" },
            updatedAt: { type: "string" },
          },
        },
        KnowledgeBase: {
          type: "object",
          required: [
            "id",
            "workspaceId",
            "slug",
            "name",
            "mode",
            "language",
            "createdAt",
            "updatedAt",
          ],
          properties: {
            id: { type: "string" },
            workspaceId: { type: "string" },
            slug: { type: "string" },
            name: { type: "string" },
            description: { type: "string" },
            mode: { type: "string", enum: ["docs", "code", "hybrid"] },
            language: { type: "string" },
            pageCount: { type: "integer" },
            qaConfig: { type: "object", additionalProperties: true },
            protectStablePages: { type: "boolean" },
            createdAt: { type: "string" },
            updatedAt: { type: "string" },
          },
        },
        KbProposal: {
          type: "object",
          required: [
            "id",
            "kbId",
            "workspaceId",
            "path",
            "title",
            "summary",
            "status",
            "baseVersionHash",
            "proposedMarkdown",
            "diffText",
            "lintWarnings",
            "preflightSummary",
            "proposerUserId",
            "proposerEmail",
            "proposerKeyId",
            "proposerKind",
            "reviewerUserId",
            "reviewerEmail",
            "reviewNote",
            "appliedCommitSha",
            "createdAt",
            "updatedAt",
            "reviewedAt",
          ],
          properties: {
            id: { type: "string" },
            kbId: { type: "string" },
            workspaceId: { type: "string" },
            path: { type: "string" },
            title: { type: "string" },
            summary: { type: "string" },
            status: {
              type: "string",
              enum: ["open", "approved", "rejected", "superseded"],
            },
            baseVersionHash: { type: ["string", "null"] },
            proposedMarkdown: { type: "string" },
            diffText: { type: "string" },
            lintWarnings: { type: "array", items: { type: "object" } },
            preflightSummary: {
              type: ["object", "null"],
              properties: {
                totalClaims: { type: "integer" },
                staleCount: { type: "integer" },
                unresolvedCount: { type: "integer" },
              },
            },
            proposerUserId: { type: ["string", "null"] },
            proposerEmail: { type: ["string", "null"] },
            proposerKeyId: { type: ["string", "null"] },
            proposerKind: { type: "string" },
            reviewerUserId: { type: ["string", "null"] },
            reviewerEmail: { type: ["string", "null"] },
            reviewNote: { type: ["string", "null"] },
            appliedCommitSha: { type: ["string", "null"] },
            createdAt: { type: "string" },
            updatedAt: { type: "string" },
            reviewedAt: { type: ["string", "null"] },
          },
        },
        CheckDiffResponse: {
          type: "object",
          required: [
            "kbId",
            "kbName",
            "checkedFiles",
            "affectedPages",
            "hasDrift",
            "totalAffectedPages",
            "totalAffectedClaims",
          ],
          properties: {
            kbId: { type: "string" },
            kbName: { type: "string" },
            checkedFiles: { type: "array", items: { type: "string" } },
            affectedPages: { type: "array", items: { type: "object" } },
            hasDrift: { type: "boolean" },
            totalAffectedPages: { type: "integer" },
            totalAffectedClaims: { type: "integer" },
            repairPrompt: { type: "string" },
          },
        },
        OkfBundleLintReport: {
          type: "object",
          required: ["pageCount", "warnings", "wantedPages"],
          properties: {
            pageCount: { type: "integer" },
            warnings: { type: "array", items: { type: "object" } },
            wantedPages: {
              type: "array",
              items: {
                type: "object",
                required: ["target", "count", "referencedBy"],
                properties: {
                  target: { type: "string" },
                  count: { type: "integer" },
                  referencedBy: { type: "array", items: { type: "string" } },
                },
              },
            },
          },
        },
        CheckDuplicateResponse: {
          type: "object",
          required: ["kbId", "hasDuplicates", "candidates"],
          properties: {
            kbId: { type: "string" },
            hasDuplicates: { type: "boolean" },
            candidates: {
              type: "array",
              items: {
                type: "object",
                required: ["path", "title", "score", "reasons"],
                properties: {
                  path: { type: "string" },
                  title: { type: "string" },
                  score: { type: "number" },
                  reasons: { type: "array", items: { type: "string" } },
                },
              },
            },
          },
        },
        ImportOkfBundleResponse: {
          type: "object",
          required: [
            "kbId",
            "mode",
            "importedFiles",
            "removedFiles",
            "pageCount",
            "sectionCount",
            "commitSha",
          ],
          properties: {
            kbId: { type: "string" },
            mode: { type: "string", enum: ["merge", "replace"] },
            importedFiles: { type: "integer", minimum: 0 },
            removedFiles: { type: "integer", minimum: 0 },
            pageCount: { type: "integer", minimum: 0 },
            sectionCount: { type: "integer", minimum: 0 },
            commitSha: { type: ["string", "null"] },
          },
        },
        MoveOkfPageResponse: {
          type: "object",
          required: [
            "kbId",
            "fromPath",
            "toPath",
            "rewrittenPages",
            "commitSha",
          ],
          properties: {
            kbId: { type: "string" },
            fromPath: { type: "string" },
            toPath: { type: "string" },
            rewrittenPages: { type: "array", items: { type: "string" } },
            commitSha: { type: ["string", "null"] },
          },
        },
        FactSweepResponse: {
          type: "object",
          required: [
            "kbId",
            "applied",
            "targetPath",
            "targetTitle",
            "staleClaim",
            "newFact",
            "totalScanned",
            "totalAffected",
            "authoritative",
            "restatements",
            "plannedEdits",
            "historicalPreserved",
            "createdProposals",
          ],
          properties: {
            kbId: { type: "string" },
            applied: { type: "boolean" },
            targetPath: { type: "string" },
            targetTitle: { type: "string" },
            staleClaim: { type: "string" },
            newFact: { type: "string" },
            totalScanned: { type: "integer" },
            totalAffected: { type: "integer" },
            authoritative: { type: ["object", "null"] },
            restatements: { type: "array", items: { type: "object" } },
            plannedEdits: { type: "array", items: { type: "object" } },
            historicalPreserved: { type: "array", items: { type: "object" } },
            createdProposals: {
              type: "array",
              items: { $ref: "#/components/schemas/KbProposal" },
            },
          },
        },
        ChatSession: {
          type: "object",
          required: [
            "id",
            "workspaceId",
            "title",
            "kbIds",
            "activeProfile",
            "pinned",
            "messageCount",
            "createdAt",
            "updatedAt",
          ],
          properties: {
            id: { type: "string" },
            workspaceId: { type: "string" },
            title: { type: "string" },
            kbIds: { type: "array", items: { type: "string" } },
            activeProfile: {
              type: "string",
              enum: ["code", "docs", "cross-kb"],
            },
            pinned: { type: "boolean" },
            shareToken: { type: ["string", "null"] },
            shareExpiresAt: { type: ["string", "null"] },
            messageCount: { type: "integer" },
            lastMessageAt: { type: ["string", "null"] },
            createdAt: { type: "string" },
            updatedAt: { type: "string" },
          },
        },
        ChatFeedback: {
          type: "object",
          required: [
            "id",
            "workspaceId",
            "sessionId",
            "messageId",
            "rating",
            "tags",
            "governanceStatus",
            "createdAt",
          ],
          properties: {
            id: { type: "string" },
            workspaceId: { type: "string" },
            sessionId: { type: "string" },
            messageId: { type: "string" },
            rating: { type: "string", enum: ["up", "down"] },
            tags: { type: "array", items: { type: "string" } },
            comment: { type: ["string", "null"] },
            targetKbId: { type: ["string", "null"] },
            targetPage: { type: ["string", "null"] },
            governanceStatus: {
              type: "string",
              enum: ["open", "triaged", "resolved"],
            },
            createdAt: { type: "string" },
            updatedAt: { type: "string" },
          },
        },
        KbFaq: {
          type: "object",
          required: [
            "id",
            "kbId",
            "workspaceId",
            "question",
            "similarQuestions",
            "answer",
            "tags",
            "enabled",
            "hitCount",
            "createdAt",
            "updatedAt",
          ],
          properties: {
            id: { type: "string" },
            kbId: { type: "string" },
            workspaceId: { type: "string" },
            question: { type: "string" },
            similarQuestions: { type: "array", items: { type: "string" } },
            answer: { type: "string" },
            sourcePage: { type: ["string", "null"] },
            tags: { type: "array", items: { type: "string" } },
            enabled: { type: "boolean" },
            hitCount: { type: "integer", minimum: 0 },
            createdBy: { type: ["string", "null"] },
            createdAt: { type: "string" },
            updatedAt: { type: "string" },
          },
        },
        WorkspaceUsageSummary: {
          type: "object",
          required: [
            "workspaceId",
            "periodDays",
            "totalEvents",
            "totalInputTokens",
            "totalOutputTokens",
            "totalTokens",
            "monthlyQuotaTokens",
            "quotaExceeded",
            "byKind",
            "byKb",
          ],
          properties: {
            workspaceId: { type: "string" },
            periodDays: { type: "integer", minimum: 1 },
            totalEvents: { type: "integer", minimum: 0 },
            totalInputTokens: { type: "integer", minimum: 0 },
            totalOutputTokens: { type: "integer", minimum: 0 },
            totalTokens: { type: "integer", minimum: 0 },
            monthlyQuotaTokens: { type: "integer", minimum: 0 },
            quotaExceeded: { type: "boolean" },
            byKind: { type: "array", items: { type: "object" } },
            byKb: { type: "array", items: { type: "object" } },
          },
        },
      },
    },
    paths: {
      "/health": {
        get: {
          tags: ["Health"],
          summary: "Basic service health",
          security: [],
          responses: { "200": { description: "Healthy" } },
        },
      },
      "/health/live": {
        get: {
          tags: ["Health"],
          summary: "Liveness probe",
          security: [],
          responses: { "200": { description: "Process is alive" } },
        },
      },
      "/health/ready": {
        get: {
          tags: ["Health"],
          summary: "Readiness probe (DB, Redis, Docreader)",
          security: [],
          responses: {
            "200": {
              description: "Database ready",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/HealthReadyResponse" },
                },
              },
            },
            "503": { description: "Database unavailable" },
          },
        },
      },
      "/openapi.json": {
        get: {
          tags: ["Health"],
          summary: "OpenAPI 3.1 JSON specification",
          security: [],
          responses: { "200": { description: "OpenAPI document" } },
        },
      },
      "/docs": {
        get: {
          tags: ["Health"],
          summary: "Interactive API Explorer",
          security: [],
          responses: { "200": { description: "HTML explorer" } },
        },
      },
      "/metrics": {
        get: {
          tags: ["Health"],
          summary:
            "Prometheus text exposition metrics (optional Bearer or X-Metrics-Token auth when METRICS_TOKEN is set)",
          security: [],
          responses: {
            "200": {
              description: "Prometheus text format metrics",
              content: {
                "text/plain": {
                  schema: { type: "string" },
                },
              },
            },
            "401": errorResponse,
          },
        },
      },
      "/api/v1/auth/status": {
        get: {
          tags: ["Auth"],
          summary:
            "Get authentication mode, setup state, and registration policy",
          security: [],
          responses: { "200": { description: "Auth status" } },
        },
      },
      "/api/v1/auth/setup": {
        post: {
          tags: ["Auth"],
          summary: "Complete one-time first-run platform admin setup",
          security: [],
          responses: {
            "201": { description: "Platform admin created and signed in" },
            "403": errorResponse,
            "429": errorResponse,
          },
        },
      },
      "/api/v1/auth/login": {
        post: {
          tags: ["Auth"],
          summary:
            "Authenticate with email and password (web sets okf_session cookie; cli returns bearer token)",
          security: [],
          responses: {
            "200": { description: "Authenticated user and workspaces" },
            "401": errorResponse,
            "403": errorResponse,
            "429": errorResponse,
          },
        },
      },
      "/api/v1/auth/register": {
        post: {
          tags: ["Auth"],
          summary:
            "Register a new user account (enabled when AUTH_REGISTRATION_MODE=open)",
          security: [],
          responses: {
            "201": { description: "User and personal workspace created" },
            "403": errorResponse,
            "409": errorResponse,
            "429": errorResponse,
          },
        },
      },
      "/api/v1/auth/invitations/{token}": {
        get: {
          tags: ["Auth"],
          summary: "Inspect a pending workspace invitation by raw token",
          security: [],
          parameters: [
            {
              name: "token",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Masked invitation metadata" },
            "404": errorResponse,
            "409": errorResponse,
          },
        },
      },
      "/api/v1/auth/invitations/{token}/accept": {
        post: {
          tags: ["Auth"],
          summary: "Accept a workspace invitation and sign in",
          security: [],
          parameters: [
            {
              name: "token",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Invitation accepted" },
            "401": errorResponse,
            "404": errorResponse,
            "409": errorResponse,
            "429": errorResponse,
          },
        },
      },
      "/api/v1/auth/me": {
        get: {
          tags: ["Auth"],
          summary:
            "Inspect active principal, user profile, and accessible workspaces with effective permissions",
          responses: {
            "200": { description: "Principal, user, and workspaces" },
            "401": errorResponse,
          },
        },
      },
      "/api/v1/auth/logout": {
        post: {
          tags: ["Auth"],
          summary: "Revoke current session and clear okf_session cookie",
          responses: { "200": { description: "Logged out" } },
        },
      },
      "/api/v1/auth/logout-all": {
        post: {
          tags: ["Auth"],
          summary: "Revoke all active sessions for the current user",
          responses: {
            "200": { description: "Revoked session count" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/auth/sessions": {
        get: {
          tags: ["Auth"],
          summary: "List active sessions for the current user",
          responses: {
            "200": { description: "Active sessions" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/auth/sessions/{sessionId}": {
        delete: {
          tags: ["Auth"],
          summary: "Revoke a specific session owned by the current user",
          parameters: [
            {
              name: "sessionId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Session revoked" },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/users/me": {
        patch: {
          tags: ["Auth"],
          summary: "Update current user display name or avatar URL",
          responses: {
            "200": { description: "Updated user" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/users/me/password": {
        post: {
          tags: ["Auth"],
          summary:
            "Change current user password and revoke all other active sessions",
          responses: {
            "200": { description: "Password updated" },
            "401": errorResponse,
            "403": errorResponse,
          },
        },
      },
      "/api/v1/admin/users": {
        get: {
          tags: ["Admin"],
          summary: "List all users (platform_admin only, paginated)",
          responses: {
            "200": { description: "Users list with pagination" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/admin/users/{userId}": {
        patch: {
          tags: ["Admin"],
          summary:
            "Update user status or systemRole (platform_admin only; protects sole admin and sole workspace owner)",
          parameters: [
            {
              name: "userId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Updated user" },
            "403": errorResponse,
            "404": errorResponse,
            "409": errorResponse,
          },
        },
      },
      "/api/v1/workspaces": {
        get: {
          tags: ["Workspaces"],
          summary: "List accessible workspaces (paginated)",
          parameters: [
            {
              name: "page",
              in: "query",
              schema: { type: "integer", default: 1 },
            },
            {
              name: "pageSize",
              in: "query",
              schema: { type: "integer", default: 20, maximum: 100 },
            },
            { name: "cursor", in: "query", schema: { type: "string" } },
            { name: "sortBy", in: "query", schema: { type: "string" } },
            {
              name: "sortOrder",
              in: "query",
              schema: { type: "string", enum: ["asc", "desc"] },
            },
            { name: "q", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "Workspaces list with pagination" },
            "401": errorResponse,
          },
        },
        post: {
          tags: ["Workspaces"],
          summary:
            "Create workspace (human session respecting ALLOW_USER_WORKSPACE_CREATE or platform_admin; forbidden for workspace-scoped API keys; supports Idempotency-Key)",
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              schema: { type: "string" },
            },
            { name: "traceparent", in: "header", schema: { type: "string" } },
          ],
          responses: {
            "201": { description: "Workspace created" },
            "400": errorResponse,
            "403": errorResponse,
            "409": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}": {
        get: {
          tags: ["Workspaces"],
          summary: "Get workspace with members (workspace:read)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Workspace and members" },
            "404": errorResponse,
          },
        },
        patch: {
          tags: ["Workspaces"],
          summary:
            "Update workspace name or description (workspace:update, admin+)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Updated workspace" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
        delete: {
          tags: ["Workspaces"],
          summary:
            "Delete workspace and all associated KBs and storage (workspace:delete, owner only)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Workspace deleted" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/transfer-ownership": {
        post: {
          tags: ["Workspaces"],
          summary:
            "Atomically transfer workspace ownership to another member (workspace:transfer, owner only)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Updated workspace members" },
            "403": errorResponse,
            "404": errorResponse,
            "409": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/invitations": {
        get: {
          tags: ["Workspaces"],
          summary: "List pending workspace invitations (member:manage, admin+)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Pending invitations" },
            "403": errorResponse,
          },
        },
        post: {
          tags: ["Workspaces"],
          summary:
            "Create a 7-day workspace invitation link (member:manage, admin+; owner role disallowed)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "201": { description: "Invitation and one-time inviteUrl" },
            "403": errorResponse,
            "409": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/invitations/{inviteId}": {
        delete: {
          tags: ["Workspaces"],
          summary:
            "Revoke a pending workspace invitation (member:manage, admin+)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "inviteId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Invitation revoked" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/overview": {
        get: {
          tags: ["Workspaces"],
          summary:
            "Get workspace project overview with aggregated KPI summary and per-KB stats (viewer+)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Workspace overview with summary KPIs and KB stats",
            },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/usage": {
        get: {
          tags: ["Workspaces"],
          summary:
            "Get workspace token usage summary and monthly quota status (kb:read)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "days",
              in: "query",
              required: false,
              schema: {
                type: "integer",
                minimum: 1,
                maximum: 365,
                default: 30,
              },
            },
          ],
          responses: {
            "200": {
              description: "Workspace usage summary",
              content: {
                "application/json": {
                  schema: {
                    $ref: "#/components/schemas/WorkspaceUsageSummary",
                  },
                },
              },
            },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/members": {
        post: {
          tags: ["Workspaces"],
          summary: "Add workspace member (admin/owner)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "201": { description: "Member added" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/members/{memberId}": {
        patch: {
          tags: ["Workspaces"],
          summary: "Update workspace member RBAC role",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "memberId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Role updated" },
            "404": errorResponse,
          },
        },
        delete: {
          tags: ["Workspaces"],
          summary:
            "Remove workspace member (admin/owner; prevents removing last owner)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "memberId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Member removed" },
            "403": errorResponse,
            "404": errorResponse,
            "409": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/api-keys": {
        get: {
          tags: ["Workspaces"],
          summary: "List active workspace API keys",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "API keys" } },
        },
        post: {
          tags: ["Workspaces"],
          summary:
            "Create scoped workspace API key (apikey:manage, supports role, scopes, allowedKbIds & expiresAt with anti-escalation)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "201": { description: "API key and one-time secretKey" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/api-keys/{keyId}": {
        delete: {
          tags: ["Workspaces"],
          summary: "Revoke workspace API key",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "keyId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Revoked" } },
        },
      },
      "/api/v1/workspaces/{wsId}/audit-logs": {
        get: {
          tags: ["Workspaces"],
          summary: "List workspace audit logs (admin/owner, paginated)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "page",
              in: "query",
              schema: { type: "integer", default: 1 },
            },
            {
              name: "pageSize",
              in: "query",
              schema: { type: "integer", default: 50, maximum: 100 },
            },
            {
              name: "limit",
              in: "query",
              schema: { type: "integer", default: 50, maximum: 100 },
            },
            { name: "cursor", in: "query", schema: { type: "string" } },
            {
              name: "sortOrder",
              in: "query",
              schema: { type: "string", enum: ["asc", "desc"] },
            },
            { name: "q", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "Audit log list with pagination" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/kbs": {
        get: {
          tags: ["Knowledge Bases"],
          summary: "List knowledge bases in workspace",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Knowledge bases" } },
        },
        post: {
          tags: ["Knowledge Bases"],
          summary: "Create OKF v0.3 knowledge base",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "201": { description: "Knowledge base created" } },
        },
      },
      "/api/v1/kbs/{kbId}": {
        get: {
          tags: ["Knowledge Bases"],
          summary: "Get knowledge base",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Knowledge base" } },
        },
        patch: {
          tags: ["Knowledge Bases"],
          summary: "Update knowledge base metadata",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Updated knowledge base" } },
        },
        delete: {
          tags: ["Knowledge Bases"],
          summary: "Delete knowledge base and Git storage (kb:delete, admin+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Deleted" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/pages": {
        get: {
          tags: ["OKF Pages"],
          summary: "List OKF concept pages",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Page summaries" } },
        },
      },
      "/api/v1/kbs/{kbId}/pages/content": {
        get: {
          tags: ["OKF Pages"],
          summary: "Read OKF page markdown, claims, and validation",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "path",
              in: "query",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Page content" } },
        },
        put: {
          tags: ["OKF Pages"],
          summary:
            "Upsert OKF page with repair, Git commit, index sync, and H2 re-index",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Saved page" } },
        },
        delete: {
          tags: ["OKF Pages"],
          summary: "Delete OKF page",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "path",
              in: "query",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Deleted" } },
        },
      },
      "/api/v1/kbs/{kbId}/pages/history": {
        get: {
          tags: ["OKF Pages"],
          summary: "Git revision history for KB or page",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            { name: "path", in: "query", schema: { type: "string" } },
          ],
          responses: { "200": { description: "Revisions" } },
        },
      },
      "/api/v1/kbs/{kbId}/pages/diff": {
        get: {
          tags: ["OKF Pages"],
          summary: "Unified Git diff between two revisions",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "path",
              in: "query",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "from",
              in: "query",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "to",
              in: "query",
              schema: { type: "string", default: "HEAD" },
            },
          ],
          responses: { "200": { description: "Unified diff" } },
        },
      },
      "/api/v1/kbs/{kbId}/pages/verify": {
        post: {
          tags: ["OKF Pages"],
          summary:
            "Record human verification event on OKF page (page:write, editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Verified page" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/pages/claims": {
        post: {
          tags: ["OKF Pages"],
          summary:
            "Apply grounded claim mutations to OKF page (page:write, editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Updated page claims" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/pages/check-duplicate": {
        post: {
          tags: ["OKF Pages"],
          summary:
            "Pre-write duplicate guard checking candidate page title and Markdown against existing KB pages (kb:read)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["title", "markdown"],
                  properties: {
                    path: { type: "string" },
                    title: { type: "string" },
                    markdown: { type: "string" },
                    threshold: { type: "number", minimum: 0, maximum: 1 },
                    limit: { type: "integer", minimum: 1, maximum: 50 },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Duplicate check candidates",
              content: {
                "application/json": {
                  schema: {
                    $ref: "#/components/schemas/CheckDuplicateResponse",
                  },
                },
              },
            },
            "400": errorResponse,
            "403": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/pages/rollback": {
        post: {
          tags: ["OKF Pages"],
          summary: "Rollback OKF page to prior Git revision",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Rolled back page" } },
        },
      },
      "/api/v1/kbs/{kbId}/pages/move": {
        post: {
          tags: ["OKF Pages"],
          summary:
            "Move/rename an OKF page atomically with relative Markdown link rewriting and claims migration (page:write, editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["fromPath", "toPath"],
                  properties: {
                    fromPath: { type: "string" },
                    toPath: { type: "string" },
                    rewriteLinks: { type: "boolean", default: true },
                    commitMessage: { type: "string" },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Page moved and links rewritten",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/MoveOkfPageResponse" },
                },
              },
            },
            "400": errorResponse,
            "403": errorResponse,
            "404": errorResponse,
            "409": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/graph": {
        get: {
          tags: ["OKF Pages"],
          summary: "Knowledge graph nodes and typed epistemic edges",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "WikiGraph" } },
        },
      },
      "/api/v1/kbs/{kbId}/lint": {
        get: {
          tags: ["OKF Pages"],
          summary:
            "Run strict OKF bundle linter returning warnings (DLP, stale verification, Mermaid, broken links, orphans, escaped table pipes) and wantedPages",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "OKF bundle lint report",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/OkfBundleLintReport" },
                },
              },
            },
          },
        },
      },
      "/api/v1/kbs/{kbId}/facts/sweep": {
        post: {
          tags: ["OKF Pages"],
          summary:
            "Plan or apply a tri-state fact sweep across authoritative and restatement pages while preserving historical pages (kb:read for dry-run, page:write for applyAsProposals: true)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["targetPath", "staleClaim", "newFact"],
                  properties: {
                    targetPath: { type: "string" },
                    staleClaim: { type: "string" },
                    newFact: { type: "string" },
                    applyAsProposals: { type: "boolean" },
                    summary: { type: "string" },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Dry-run fact sweep plan",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/FactSweepResponse" },
                },
              },
            },
            "201": {
              description: "Fact sweep applied and proposals created",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/FactSweepResponse" },
                },
              },
            },
            "400": errorResponse,
            "403": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/export/okf": {
        get: {
          tags: ["OKF Pages"],
          summary: "Export complete OKF v0.3 markdown bundle",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "OKF bundle files" } },
        },
      },
      "/api/v1/kbs/{kbId}/import/okf": {
        post: {
          tags: ["OKF Pages"],
          summary:
            "Import an OKF v0.3 markdown bundle in merge or replace mode with atomic Git commit and full reindex (page:write, editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["files"],
                  properties: {
                    files: {
                      type: "array",
                      minItems: 1,
                      maxItems: 2000,
                      items: {
                        type: "object",
                        required: ["path", "content"],
                        properties: {
                          path: { type: "string" },
                          content: { type: "string" },
                        },
                      },
                    },
                    mode: {
                      type: "string",
                      enum: ["merge", "replace"],
                      default: "merge",
                    },
                    commitMessage: { type: "string" },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "OKF bundle imported and reindexed",
              content: {
                "application/json": {
                  schema: {
                    $ref: "#/components/schemas/ImportOkfBundleResponse",
                  },
                },
              },
            },
            "400": errorResponse,
            "403": errorResponse,
            "404": errorResponse,
            "422": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/claims": {
        get: {
          tags: ["OKF Pages"],
          summary: "Inspect grounded claims and evidence drift",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Claims and grounding issues" } },
        },
      },
      "/api/v1/kbs/{kbId}/claims/check-diff": {
        post: {
          tags: ["OKF Pages"],
          summary:
            "Check a unified git diff or changed file list against KB claims and sources for drift",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    gitDiff: { type: "string" },
                    changedFiles: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["path"],
                        properties: {
                          path: { type: "string" },
                          deleted: { type: "boolean" },
                          hunks: {
                            type: "array",
                            items: {
                              type: "object",
                              required: ["start", "end"],
                              properties: {
                                start: { type: "integer" },
                                end: { type: "integer" },
                              },
                            },
                          },
                        },
                      },
                    },
                    includePrompt: { type: "boolean" },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Drift gate report and optional repair prompt",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/CheckDiffResponse" },
                },
              },
            },
          },
        },
      },
      "/api/v1/kbs/{kbId}/proposals": {
        get: {
          tags: ["OKF Pages"],
          summary: "List page revision proposals for a knowledge base",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "status",
              in: "query",
              required: false,
              schema: {
                type: "string",
                enum: ["open", "approved", "rejected", "superseded", "all"],
              },
            },
            {
              name: "page",
              in: "query",
              required: false,
              schema: { type: "integer" },
            },
            {
              name: "pageSize",
              in: "query",
              required: false,
              schema: { type: "integer" },
            },
          ],
          responses: {
            "200": {
              description: "Paginated proposals with openCount",
            },
          },
        },
        post: {
          tags: ["OKF Pages"],
          summary: "Create a draft OKF page revision proposal",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["path", "markdown"],
                  properties: {
                    path: { type: "string" },
                    markdown: { type: "string" },
                    summary: { type: "string" },
                    baseVersionHash: { type: "string" },
                    claimOps: { type: "array", items: { type: "object" } },
                    blockOnDlp: { type: "boolean" },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Proposal created" },
            "422": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/proposals/{proposalId}": {
        get: {
          tags: ["OKF Pages"],
          summary: "Get a page revision proposal by ID",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "proposalId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Proposal detail" },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/proposals/{proposalId}/approve": {
        post: {
          tags: ["OKF Pages"],
          summary: "Approve and merge an open page revision proposal into Git",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "proposalId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    note: { type: "string" },
                    force: { type: "boolean" },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "Proposal approved and committed" },
            "409": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/proposals/{proposalId}/reject": {
        post: {
          tags: ["OKF Pages"],
          summary: "Reject an open page revision proposal",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "proposalId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    note: { type: "string" },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "Proposal rejected" },
            "409": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/sources": {
        get: {
          tags: ["Sources & Compile"],
          summary: "List ingested data sources",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Data sources" } },
        },
        post: {
          tags: ["Sources & Compile"],
          summary:
            "Ingest source (multipart upload or JSON upload/url/git/feishu/notion)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "201": { description: "Source ingested" } },
        },
      },
      "/api/v1/kbs/{kbId}/sources/{sourceId}/chunks": {
        get: {
          tags: ["Sources & Compile"],
          summary:
            "List paginated source chunks with optional search filtering (viewer+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "sourceId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "page",
              in: "query",
              schema: { type: "integer", default: 1 },
            },
            {
              name: "pageSize",
              in: "query",
              schema: { type: "integer", default: 20, maximum: 100 },
            },
            { name: "q", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "Source metadata, chunks, and pagination" },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/sources/{sourceId}/sync": {
        post: {
          tags: ["Sources & Compile"],
          summary: "Sync data source and run claims drift preflight",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "sourceId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Synced source and driftIssues" },
          },
        },
      },
      "/api/v1/kbs/{kbId}/sources/{sourceId}": {
        delete: {
          tags: ["Sources & Compile"],
          summary: "Delete data source",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "sourceId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Deleted" } },
        },
      },
      "/api/v1/kbs/{kbId}/compile": {
        post: {
          tags: ["Sources & Compile"],
          summary:
            "Enqueue async OKF wiki compile job (supports resumeJobId checkpoint resume)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    type: {
                      type: "string",
                      enum: ["compile", "sync", "verify"],
                    },
                    mode: {
                      type: "string",
                      enum: ["full", "incremental", "init", "update"],
                    },
                    force: { type: "boolean" },
                    language: { type: "string" },
                    compilerMode: {
                      type: "string",
                      enum: ["auto", "claude-agent-sdk", "fallback"],
                    },
                    instructions: { type: "string" },
                    maxPages: { type: "integer", minimum: 1, maximum: 100 },
                    sourceIds: { type: "array", items: { type: "string" } },
                    resumeJobId: { type: "string" },
                  },
                },
              },
            },
          },
          responses: { "202": { description: "Compile job queued" } },
        },
      },
      "/api/v1/kbs/{kbId}/reindex": {
        post: {
          tags: ["Sources & Compile"],
          summary:
            "Rebuild KB OKF section index and backfill section & source_chunk vector embeddings (editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Reindex & embedding backfill summary",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: [
                      "kbId",
                      "pageCount",
                      "sectionCount",
                      "sourceChunkCount",
                      "embeddingCount",
                      "hybridEnabled",
                      "rerankEnabled",
                    ],
                    properties: {
                      kbId: { type: "string" },
                      pageCount: { type: "integer" },
                      sectionCount: { type: "integer" },
                      sourceChunkCount: { type: "integer" },
                      embeddingCount: { type: "integer" },
                      hybridEnabled: { type: "boolean" },
                      rerankEnabled: { type: "boolean" },
                      embeddingModel: { type: "string" },
                    },
                  },
                },
              },
            },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/jobs": {
        get: {
          tags: ["Sources & Compile"],
          summary: "List compile jobs for KB",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Compile jobs" } },
        },
      },
      "/api/v1/jobs/{jobId}": {
        get: {
          tags: ["Sources & Compile"],
          summary: "Get compile job status",
          parameters: [
            {
              name: "jobId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Compile job" },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/search": {
        post: {
          tags: ["Retrieval & Q&A"],
          summary:
            "BM25 + CJK trigram, exact, or hybrid semantic + RRF (+ optional rerank) search over OKF H2 sections",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["query"],
                  properties: {
                    kbId: { type: "string" },
                    kbIds: { type: "array", items: { type: "string" } },
                    workspaceId: { type: "string" },
                    query: { type: "string" },
                    paths: { type: "array", items: { type: "string" } },
                    limit: { type: "integer", minimum: 1, maximum: 20 },
                    mode: {
                      type: "string",
                      enum: ["bm25", "exact", "hybrid"],
                      default: "bm25",
                    },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description:
                "Ranked H2 section hits (with optional hybridUsed and reranked flags)",
            },
          },
        },
      },
      "/api/v1/read": {
        post: {
          tags: ["Retrieval & Q&A"],
          summary:
            "Read exact H2 sections with optional OKF source & claim provenance",
          responses: {
            "200": { description: "Section content and provenance" },
          },
        },
      },
      "/api/v1/read/batch": {
        post: {
          tags: ["Retrieval & Q&A"],
          summary:
            "Batch-read multiple OKF pages/sections with deduplication and maxTokens budget trimming",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["items"],
                  properties: {
                    items: {
                      type: "array",
                      minItems: 1,
                      maxItems: 30,
                      items: {
                        type: "object",
                        required: ["kbId", "page"],
                        properties: {
                          kbId: { type: "string" },
                          page: { type: "string" },
                          sections: {
                            type: "array",
                            items: { type: "string" },
                          },
                          includeProvenance: { type: "boolean" },
                        },
                      },
                    },
                    maxTokens: {
                      type: "integer",
                      minimum: 200,
                      maximum: 32000,
                      default: 6000,
                    },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Token-budgeted batch section items and totals",
            },
            "400": errorResponse,
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/context/pack": {
        post: {
          tags: ["Retrieval & Q&A"],
          summary:
            "Assemble progressive L0-L3 token-budgeted OKF context from activeFiles, gitDiff, and/or query",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    workspaceId: { type: "string" },
                    kbId: { type: "string" },
                    kbIds: { type: "array", items: { type: "string" } },
                    query: { type: "string" },
                    activeFiles: { type: "array", items: { type: "string" } },
                    gitDiff: { type: "string" },
                    maxTokens: {
                      type: "integer",
                      minimum: 200,
                      maximum: 32000,
                      default: 6000,
                    },
                    includeGraphNeighbors: { type: "boolean", default: true },
                    includeProvenance: { type: "boolean", default: true },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description:
                "Packed Markdown context with budget stats, matchedPages, neighborPages, citations, and drift warnings",
            },
            "400": errorResponse,
            "403": errorResponse,
          },
        },
      },
      "/api/v1/ask": {
        post: {
          tags: ["Retrieval & Q&A"],
          summary:
            "Grounded Q&A powered by Claude Agent SDK (JSON or SSE stream)",
          responses: {
            "200": { description: "Answer JSON or text/event-stream" },
          },
        },
      },
      "/api/v1/chat": {
        post: {
          tags: ["Retrieval & Q&A"],
          summary:
            "Vercel AI SDK UI Message Stream chat endpoint wrapping Claude Agent SDK Q&A (viewer+)",
          responses: {
            "200": {
              description:
                "SSE UI Message Stream (x-vercel-ai-ui-message-stream: v1)",
            },
            "400": errorResponse,
            "403": errorResponse,
          },
        },
      },
      "/api/v1/webhooks/sync/{connId}": {
        post: {
          tags: ["External Sync"],
          summary:
            "Receive GitHub (X-Hub-Signature-256) or GitLab (X-Gitlab-Token) push webhooks to trigger incremental sync",
          security: [],
          parameters: [
            {
              name: "connId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Ping or ignored non-push event" },
            "202": {
              description: "Webhook verified and incremental sync executed",
            },
            "400": errorResponse,
            "401": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/connectors/plugins": {
        get: {
          tags: ["External Sync"],
          summary:
            "List registered external connector plugins and their schema-driven configFields",
          responses: {
            "200": { description: "Registered connector plugin manifests" },
          },
        },
      },
      "/api/v1/kbs/{kbId}/sync-connections": {
        get: {
          tags: ["External Sync"],
          summary: "List external sync connections for a KB (paginated)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Masked sync connections and pagination" },
            "404": errorResponse,
          },
        },
        post: {
          tags: ["External Sync"],
          summary:
            "Create an external sync connection (editor+, credentials AES-256-GCM encrypted, Idempotency-Key supported)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "Idempotency-Key",
              in: "header",
              schema: { type: "string" },
            },
          ],
          responses: {
            "201": { description: "Sync connection created (secrets masked)" },
            "400": errorResponse,
            "403": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/sync-connections/test": {
        post: {
          tags: ["External Sync"],
          summary: "Test draft connector credentials before saving (editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Connection test result" },
          },
        },
      },
      "/api/v1/kbs/{kbId}/sync-connections/browse": {
        post: {
          tags: ["External Sync"],
          summary:
            "Browse remote resources using draft connector credentials (editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Remote resources list" },
          },
        },
      },
      "/api/v1/kbs/{kbId}/sync-connections/{connId}": {
        patch: {
          tags: ["External Sync"],
          summary:
            "Update sync connection config, status, or schedule (editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "connId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Updated sync connection" },
            "404": errorResponse,
          },
        },
        delete: {
          tags: ["External Sync"],
          summary: "Delete an external sync connection (editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "connId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Deleted" },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/sync-connections/{connId}/test": {
        post: {
          tags: ["External Sync"],
          summary: "Test a saved external sync connection (editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "connId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Connection test result" },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/sync-connections/{connId}/browse": {
        post: {
          tags: ["External Sync"],
          summary: "Browse remote resources for a saved connection (editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "connId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Remote resources list" },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/sync-connections/{connId}/run": {
        post: {
          tags: ["External Sync"],
          summary:
            "Trigger an external sync run with automatic Claims drift check and OKF v0.3 compile (editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "connId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Sync run log and optional spawned compileJob",
            },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/sync-connections/{connId}/logs": {
        get: {
          tags: ["External Sync"],
          summary: "List paginated run logs for an external sync connection",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "connId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Sync run logs and pagination" },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/qa-profile": {
        get: {
          tags: ["Knowledge Bases"],
          summary:
            "Get adaptive QA profile, source composition, readiness, and starter questions for a knowledge base",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "KB QA profile response" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/chat/sessions": {
        get: {
          tags: ["Retrieval & Q&A"],
          summary:
            "List persisted chat sessions in a workspace (pinned first, searchable by title and message text)",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            { name: "kbId", in: "query", schema: { type: "string" } },
            { name: "q", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "Chat sessions and pagination" },
            "403": errorResponse,
          },
        },
        post: {
          tags: ["Retrieval & Q&A"],
          summary: "Create a new persisted chat session in a workspace",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "201": { description: "Created chat session" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/workspaces/{wsId}/chat/sessions/import": {
        post: {
          tags: ["Retrieval & Q&A"],
          summary:
            "Bulk import legacy localStorage chat sessions into server storage",
          parameters: [
            {
              name: "wsId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "201": { description: "Import summary" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/chat/sessions/{sessionId}": {
        get: {
          tags: ["Retrieval & Q&A"],
          summary: "Get a chat session and its full message tree with feedback",
          parameters: [
            {
              name: "sessionId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Session and messages" },
            "404": errorResponse,
          },
        },
        patch: {
          tags: ["Retrieval & Q&A"],
          summary: "Update chat session title, pinned state, or KB scope",
          parameters: [
            {
              name: "sessionId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Updated chat session" },
            "404": errorResponse,
          },
        },
        delete: {
          tags: ["Retrieval & Q&A"],
          summary:
            "Delete a chat session and cascade delete its messages and feedback",
          parameters: [
            {
              name: "sessionId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Deleted" },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/chat/sessions/{sessionId}/share": {
        post: {
          tags: ["Retrieval & Q&A"],
          summary:
            "Create a read-only share token for a chat session (editor+)",
          parameters: [
            {
              name: "sessionId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "201": { description: "Share token metadata" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
        delete: {
          tags: ["Retrieval & Q&A"],
          summary: "Revoke a chat session share token (editor+)",
          parameters: [
            {
              name: "sessionId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Share revoked" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/chat/shared/{shareToken}": {
        get: {
          tags: ["Retrieval & Q&A"],
          summary:
            "Read a shared chat session snapshot (redacts actor credentials)",
          parameters: [
            {
              name: "shareToken",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Shared chat session snapshot" },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/chat/messages/{messageId}/feedback": {
        post: {
          tags: ["Retrieval & Q&A"],
          summary: "Submit or update structured feedback on a chat message",
          parameters: [
            {
              name: "messageId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "201": { description: "Saved chat feedback" },
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/feedback": {
        get: {
          tags: ["Knowledge Bases"],
          summary:
            "List Q&A feedback governance items targeting a knowledge base (editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "status",
              in: "query",
              schema: { type: "string", enum: ["open", "triaged", "resolved"] },
            },
            {
              name: "rating",
              in: "query",
              schema: { type: "string", enum: ["up", "down"] },
            },
          ],
          responses: {
            "200": { description: "KB feedback list and pagination" },
            "403": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/feedback/{feedbackId}": {
        patch: {
          tags: ["Knowledge Bases"],
          summary:
            "Update governance status on a KB Q&A feedback item (editor+)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "feedbackId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Updated feedback item" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/faqs": {
        get: {
          tags: ["Knowledge Bases"],
          summary: "List curated FAQ entries for a knowledge base (kb:read)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "enabledOnly",
              in: "query",
              required: false,
              schema: { type: "boolean" },
            },
            {
              name: "q",
              in: "query",
              required: false,
              schema: { type: "string" },
            },
            {
              name: "page",
              in: "query",
              required: false,
              schema: { type: "integer", default: 1 },
            },
            {
              name: "pageSize",
              in: "query",
              required: false,
              schema: { type: "integer", default: 20, maximum: 100 },
            },
          ],
          responses: {
            "200": { description: "Paginated FAQ list" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
        post: {
          tags: ["Knowledge Bases"],
          summary: "Create a curated FAQ entry (page:write)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["question", "answer"],
                  properties: {
                    question: { type: "string" },
                    similarQuestions: {
                      type: "array",
                      items: { type: "string" },
                    },
                    answer: { type: "string" },
                    sourcePage: { type: ["string", "null"] },
                    tags: { type: "array", items: { type: "string" } },
                    enabled: { type: "boolean" },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "FAQ created" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/faqs/{faqId}": {
        patch: {
          tags: ["Knowledge Bases"],
          summary: "Update a curated FAQ entry (page:write)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "faqId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "Updated FAQ" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
        delete: {
          tags: ["Knowledge Bases"],
          summary: "Delete a curated FAQ entry (page:write)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "faqId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": { description: "FAQ deleted" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/api/v1/kbs/{kbId}/faqs/from-feedback": {
        post: {
          tags: ["Knowledge Bases"],
          summary:
            "Convert a chat feedback item into a curated FAQ entry and optionally resolve the feedback (page:write)",
          parameters: [
            {
              name: "kbId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["feedbackId", "answer"],
                  properties: {
                    feedbackId: { type: "string" },
                    question: { type: "string" },
                    answer: { type: "string" },
                    similarQuestions: {
                      type: "array",
                      items: { type: "string" },
                    },
                    sourcePage: { type: "string" },
                    tags: { type: "array", items: { type: "string" } },
                    resolveFeedback: { type: "boolean", default: true },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "FAQ created from feedback" },
            "403": errorResponse,
            "404": errorResponse,
          },
        },
      },
      "/mcp": {
        post: {
          tags: ["MCP"],
          summary:
            "Remote Streamable HTTP MCP JSON-RPC endpoint (supports ?profile=agent|read|full or X-OKF-MCP-Profile)",
          parameters: [
            {
              name: "kbId",
              in: "query",
              required: false,
              schema: { type: "string" },
            },
            {
              name: "profile",
              in: "query",
              required: false,
              schema: {
                type: "string",
                enum: ["agent", "read", "full"],
                default: "full",
              },
            },
            {
              name: "X-OKF-MCP-Profile",
              in: "header",
              required: false,
              schema: {
                type: "string",
                enum: ["agent", "read", "full"],
                default: "full",
              },
            },
          ],
          responses: { "200": { description: "MCP JSON-RPC response" } },
        },
      },
    },
  };
}

export function renderOpenApiDocsHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OKF-KB Platform API Explorer</title>
  <style>
    :root { color-scheme: light; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; }
    body { margin: 0; background: #f8fafc; color: #0f172a; }
    header { background: #0f172a; color: #f8fafc; padding: 18px 24px; display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; }
    header h1 { margin: 0; font-size: 18px; letter-spacing: -0.01em; }
    header a { color: #93c5fd; font-size: 13px; text-decoration: none; }
    .controls { display: flex; gap: 8px; align-items: center; }
    .controls input { padding: 6px 10px; border-radius: 6px; border: 1px solid #334155; background: #1e293b; color: #f8fafc; width: 240px; font-size: 13px; }
    main { max-width: 1120px; margin: 20px auto; padding: 0 20px 60px; }
    .tag { margin-top: 24px; }
    .tag h2 { font-size: 15px; text-transform: uppercase; letter-spacing: 0.06em; color: #475569; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }
    .op { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; margin: 10px 0; overflow: hidden; }
    .op-head { display: flex; gap: 12px; align-items: center; padding: 10px 14px; cursor: pointer; }
    .op-head:hover { background: #f8fafc; }
    .method { font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 4px; text-transform: uppercase; min-width: 54px; text-align: center; }
    .GET { background: #dbeafe; color: #1d4ed8; }
    .POST { background: #dcfce7; color: #15803d; }
    .PUT { background: #fef3c7; color: #b45309; }
    .PATCH { background: #ede9fe; color: #6d28d9; }
    .DELETE { background: #fee2e2; color: #b91c1c; }
    .path { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 13px; font-weight: 600; }
    .summary { color: #64748b; font-size: 13px; margin-left: auto; }
    .op-body { display: none; border-top: 1px solid #e2e8f0; padding: 14px; background: #fcfcfd; }
    .op.open .op-body { display: block; }
    .row { display: flex; gap: 8px; margin-bottom: 10px; }
    .row input, textarea { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px; width: 100%; box-sizing: border-box; }
    button { background: #0f172a; color: #fff; border: none; border-radius: 6px; padding: 8px 14px; font-size: 13px; cursor: pointer; }
    button:hover { background: #1e293b; }
    pre { background: #0f172a; color: #e2e8f0; padding: 12px; border-radius: 6px; overflow: auto; font-size: 12px; max-height: 360px; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>OKF-KB Platform API Explorer</h1>
      <a href="/openapi.json" target="_blank" rel="noreferrer">Download OpenAPI 3.1 JSON (/openapi.json)</a>
    </div>
    <div class="controls">
      <label for="apiKey" style="font-size:12px;color:#cbd5e1;">API Key:</label>
      <input id="apiKey" value="okf_dev_local_key" placeholder="okf_dev_local_key" />
    </div>
  </header>
  <main id="app">Loading OpenAPI 3.1 specification...</main>
  <script>
    async function init() {
      const app = document.getElementById("app");
      const res = await fetch("/openapi.json");
      const spec = await res.json();
      const grouped = {};
      for (const [pathStr, methods] of Object.entries(spec.paths || {})) {
        for (const [method, meta] of Object.entries(methods)) {
          const tag = (meta.tags && meta.tags[0]) || "General";
          (grouped[tag] ||= []).push({ method: method.toUpperCase(), path: pathStr, meta });
        }
      }
      app.innerHTML = "";
      for (const [tag, items] of Object.entries(grouped)) {
        const sec = document.createElement("section");
        sec.className = "tag";
        sec.innerHTML = "<h2>" + tag + "</h2>";
        for (const item of items) {
          const card = document.createElement("div");
          card.className = "op";
          const head = document.createElement("div");
          head.className = "op-head";
          head.innerHTML =
            '<span class="method ' + item.method + '">' + item.method + '</span>' +
            '<span class="path">' + item.path + '</span>' +
            '<span class="summary">' + (item.meta.summary || "") + '</span>';
          head.onclick = () => card.classList.toggle("open");

          const body = document.createElement("div");
          body.className = "op-body";
          const pathInput = document.createElement("input");
          pathInput.value = item.path.replace("{wsId}", "ws-default");
          const row = document.createElement("div");
          row.className = "row";
          const sendBtn = document.createElement("button");
          sendBtn.textContent = "Send";
          row.append(pathInput, sendBtn);
          body.append(row);

          let bodyInput = null;
          if (["POST", "PUT", "PATCH"].includes(item.method)) {
            bodyInput = document.createElement("textarea");
            bodyInput.rows = 4;
            bodyInput.placeholder = '{"key": "value"}';
            body.append(bodyInput);
          }

          const out = document.createElement("pre");
          out.style.display = "none";
          body.append(out);

          sendBtn.onclick = async () => {
            const key = document.getElementById("apiKey").value.trim();
            const headers = {};
            if (key) headers["Authorization"] = "Bearer " + key;
            const opts = { method: item.method, headers };
            if (bodyInput && bodyInput.value.trim()) {
              headers["Content-Type"] = "application/json";
              opts.body = bodyInput.value;
            }
            out.style.display = "block";
            out.textContent = "Sending...";
            try {
              const r = await fetch(pathInput.value, opts);
              const txt = await r.text();
              let formatted = txt;
              try { formatted = JSON.stringify(JSON.parse(txt), null, 2); } catch {}
              out.textContent = "HTTP " + r.status + " (X-Request-Id: " + (r.headers.get("x-request-id") || "-") + ")\\n\\n" + formatted;
            } catch (err) {
              out.textContent = String(err);
            }
          };

          card.append(head, body);
          sec.append(card);
        }
        app.append(sec);
      }
    }
    init();
  </script>
</body>
</html>`;
}
