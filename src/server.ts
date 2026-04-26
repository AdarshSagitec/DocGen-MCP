import express, { Request, Response } from "express";
import * as z from "zod/v4";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const PORT = Number(process.env.PORT ?? 3000);

const AZDO_PAT = process.env.AZDO_PAT ?? "";
const AZDO_ORG = process.env.AZDO_ORG ?? "";
const AZDO_PROJECT = process.env.AZDO_PROJECT ?? "";
const AZDO_REPO = process.env.AZDO_REPO ?? "";

const GITHUB_TOKEN = process.env.GITHUB_TOKEN ?? "";
const GITHUB_OWNER = process.env.GITHUB_OWNER ?? "";
const GITHUB_REPO = process.env.GITHUB_REPO ?? "";

type Source = "azure_devops" | "github";

type AzureItem = {
  path?: string;
  isFolder?: boolean;
  gitObjectType?: string;
  objectId?: string;
  url?: string;
};

type AzureItemsResponse = {
  count: number;
  value: AzureItem[];
};

type GitHubContentItem = {
  type: "dir" | "file" | "symlink" | "submodule";
  name: string;
  path: string;
  sha: string;
  size: number;
  url: string;
  html_url: string;
  download_url: string | null;
};

type GitHubFileResponse = {
  type: "file";
  name: string;
  path: string;
  sha: string;
  size: number;
  content?: string;
  encoding?: string;
  download_url: string | null;
};

function requireValue(name: string, value: string): void {
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
}

function basicAuthHeader(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

async function httpJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`HTTP ${response.status} ${response.statusText} for ${url}\n${body}`);
  }

  return (await response.json()) as T;
}

async function httpText(url: string, init?: RequestInit): Promise<string> {
  const response = await fetch(url, init);

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`HTTP ${response.status} ${response.statusText} for ${url}\n${body}`);
  }

  return await response.text();
}

function trimText(value: string, max = 15000): string {
  return value.length > max ? `${value.slice(0, max)}\n\n[truncated]` : value;
}

function githubHeaders(): HeadersInit {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
  };

  if (GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
  }

  return headers;
}

function azureHeaders(): HeadersInit {
  requireValue("AZDO_PAT", AZDO_PAT);

  return {
    Accept: "application/json",
    Authorization: basicAuthHeader("", AZDO_PAT)
  };
}

async function listAzureFiles(path = "/", recursionLevel: "OneLevel" | "Full" = "OneLevel"): Promise<AzureItem[]> {
  requireValue("AZDO_ORG", AZDO_ORG);
  requireValue("AZDO_PROJECT", AZDO_PROJECT);
  requireValue("AZDO_REPO", AZDO_REPO);

  const url = new URL(
    `https://dev.azure.com/${encodeURIComponent(AZDO_ORG)}/${encodeURIComponent(AZDO_PROJECT)}` +
      `/_apis/git/repositories/${encodeURIComponent(AZDO_REPO)}/items`
  );

  url.searchParams.set("scopePath", path);
  url.searchParams.set("recursionLevel", recursionLevel);
  url.searchParams.set("includeContentMetadata", "true");
  url.searchParams.set("api-version", "7.1");

  const data = await httpJson<AzureItemsResponse>(url.toString(), { headers: azureHeaders() });
  return data.value ?? [];
}

async function getAzureFileContent(path: string): Promise<string> {
  requireValue("AZDO_ORG", AZDO_ORG);
  requireValue("AZDO_PROJECT", AZDO_PROJECT);
  requireValue("AZDO_REPO", AZDO_REPO);

  const url = new URL(
    `https://dev.azure.com/${encodeURIComponent(AZDO_ORG)}/${encodeURIComponent(AZDO_PROJECT)}` +
      `/_apis/git/repositories/${encodeURIComponent(AZDO_REPO)}/items`
  );

  url.searchParams.set("path", path);
  url.searchParams.set("includeContent", "true");
  url.searchParams.set("api-version", "7.1");

  return await httpText(url.toString(), {
    headers: {
      Accept: "text/plain",
      Authorization: basicAuthHeader("", AZDO_PAT)
    }
  });
}

async function listGitHubFiles(path = "", ref?: string): Promise<GitHubContentItem[]> {
  requireValue("GITHUB_OWNER", GITHUB_OWNER);
  requireValue("GITHUB_REPO", GITHUB_REPO);

  const cleanPath = path.replace(/^\/+/, "");
  const url = new URL(
    `https://api.github.com/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${cleanPath}`
  );

  if (ref) {
    url.searchParams.set("ref", ref);
  }

  const result = await httpJson<GitHubContentItem[] | GitHubFileResponse>(url.toString(), {
    headers: githubHeaders()
  });

  if (Array.isArray(result)) {
    return result;
  }

  return [
    {
      type: "file",
      name: result.name,
      path: result.path,
      sha: result.sha,
      size: result.size,
      url: "",
      html_url: "",
      download_url: result.download_url
    }
  ];
}

async function getGitHubFileContent(path: string, ref?: string): Promise<string> {
  requireValue("GITHUB_OWNER", GITHUB_OWNER);
  requireValue("GITHUB_REPO", GITHUB_REPO);

  const cleanPath = path.replace(/^\/+/, "");
  const url = new URL(
    `https://api.github.com/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${cleanPath}`
  );

  if (ref) {
    url.searchParams.set("ref", ref);
  }

  const result = await httpJson<GitHubFileResponse>(url.toString(), {
    headers: githubHeaders()
  });

  if (result.encoding === "base64" && result.content) {
    return Buffer.from(result.content.replace(/\n/g, ""), "base64").toString("utf8");
  }

  if (result.download_url) {
    return await httpText(result.download_url, { headers: githubHeaders() });
  }

  throw new Error(`Unable to read GitHub file content for ${path}`);
}

async function walkGitHubFiles(path = "", ref?: string, seen = new Set<string>()): Promise<GitHubContentItem[]> {
  const items = await listGitHubFiles(path, ref);
  const result: GitHubContentItem[] = [];

  for (const item of items) {
    if (seen.has(item.path)) {
      continue;
    }

    seen.add(item.path);
    result.push(item);

    if (item.type === "dir") {
      const children = await walkGitHubFiles(item.path, ref, seen);
      result.push(...children);
    }
  }

  return result;
}

function toTextResult(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2)
      }
    ]
  };
}

function createServer(): McpServer {
  const server = new McpServer({
    name: "simple-dual-repo-mcp",
    version: "1.0.0"
  });

  server.registerTool(
    "list_sources",
    {
      title: "List sources",
      description: "Shows which fixed repositories are configured for this MCP server.",
      inputSchema: {}
    },
    async () =>
      toTextResult({
        ok: true,
        sources: [
          {
            source: "azure_devops",
            organization: AZDO_ORG || null,
            project: AZDO_PROJECT || null,
            repository: AZDO_REPO || null
          },
          {
            source: "github",
            owner: GITHUB_OWNER || null,
            repository: GITHUB_REPO || null
          }
        ]
      })
  );

  server.registerTool(
    "list_files",
    {
      title: "List files",
      description: "Lists files and folders from the fixed Azure DevOps or GitHub repository.",
      inputSchema: {
        source: z.enum(["azure_devops", "github"]),
        path: z.string().optional().default("/").describe("Folder path like / or /src"),
        recursive: z.boolean().optional().default(false),
        ref: z.string().optional().describe("GitHub branch or ref")
      }
    },
    async (args) => {
      if (args.source === "azure_devops") {
        const items = await listAzureFiles(args.path ?? "/", args.recursive ? "Full" : "OneLevel");

        return toTextResult({
          ok: true,
          source: "azure_devops",
          organization: AZDO_ORG,
          project: AZDO_PROJECT,
          repository: AZDO_REPO,
          path: args.path ?? "/",
          recursive: args.recursive ?? false,
          count: items.length,
          items: items.map((item) => ({
            path: item.path,
            isFolder: item.isFolder ?? false,
            gitObjectType: item.gitObjectType,
            objectId: item.objectId
          }))
        });
      }

      const path = args.path === "/" ? "" : args.path ?? "";
      const items = args.recursive ? await walkGitHubFiles(path, args.ref) : await listGitHubFiles(path, args.ref);

      return toTextResult({
        ok: true,
        source: "github",
        owner: GITHUB_OWNER,
        repository: GITHUB_REPO,
        path: args.path ?? "/",
        recursive: args.recursive ?? false,
        ref: args.ref ?? null,
        count: items.length,
        items: items.map((item) => ({
          path: `/${item.path}`,
          type: item.type,
          size: item.size,
          html_url: item.html_url
        }))
      });
    }
  );

  server.registerTool(
    "get_file_content",
    {
      title: "Get file content",
      description: "Reads a text file from the fixed Azure DevOps or GitHub repository.",
      inputSchema: {
        source: z.enum(["azure_devops", "github"]),
        path: z.string().min(1).describe("Full file path like /README.md"),
        ref: z.string().optional().describe("GitHub branch or ref")
      }
    },
    async (args) => {
      if (args.source === "azure_devops") {
        const content = await getAzureFileContent(args.path);

        return toTextResult({
          ok: true,
          source: "azure_devops",
          organization: AZDO_ORG,
          project: AZDO_PROJECT,
          repository: AZDO_REPO,
          path: args.path,
          content: trimText(content)
        });
      }

      const content = await getGitHubFileContent(args.path, args.ref);

      return toTextResult({
        ok: true,
        source: "github",
        owner: GITHUB_OWNER,
        repository: GITHUB_REPO,
        path: args.path,
        ref: args.ref ?? null,
        content: trimText(content)
      });
    }
  );

  return server;
}

const app = express();
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req: Request, res: Response) => {
  res.status(200).json({
    ok: true,
    service: "simple-dual-repo-mcp"
  });
});

app.post("/mcp", async (req: Request, res: Response) => {
  const server = createServer();

  try {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);

    res.on("close", () => {
      transport.close();
      server.close();
    });
  } catch (error) {
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: error instanceof Error ? error.message : "Internal server error"
        },
        id: null
      });
    }
  }
});

app.listen(PORT, () => {
  console.log(`Health: http://localhost:${PORT}/health`);
  console.log(`MCP:    http://localhost:${PORT}/mcp`);
});
