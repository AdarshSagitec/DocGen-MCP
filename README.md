# simple-dual-repo-mcp

Tiny MCP server for Copilot Studio with 2 fixed repository backends:

- Azure DevOps Git
- GitHub

## Tools

- `list_sources`
- `list_files`
- `get_file_content`

## Configure

Copy `.env.example` to `.env` and fill:

- `AZDO_PAT`, `AZDO_ORG`, `AZDO_PROJECT`, `AZDO_REPO`
- `GITHUB_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO`

## Deploy

This project is designed for Azure Container Apps.

Expose:

- `/health`
- `/mcp`

## Copilot Studio

Add the public `https://<app-url>/mcp` endpoint as an MCP server and enable generative orchestration.
