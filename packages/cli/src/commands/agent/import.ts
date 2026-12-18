import type { Command } from "commander";
import { connectToDaemon } from "../../utils/client.js";
import { collectMultiple } from "../../utils/command-options.js";
import type { CommandError, CommandOptions, SingleResult } from "../../output/index.js";
import {
  agentRunSchema,
  resolveExistingRunWorkspace,
  type AgentRunResult,
  type RunWorkspaceLookupClient,
} from "./run.js";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";

export function addImportOptions(cmd: Command): Command {
  return cmd
    .description("Import an existing provider session as a Paseo agent")
    .argument("<id>", "Provider session/thread ID to import")
    .requiredOption("--provider <provider>", "Agent provider id")
    .option(
      "--cwd <path>",
      "Working directory for providers that require it (default: current, or the --workspace directory)",
    )
    .option(
      "--workspace <id>",
      "Import into an existing workspace (default: the oldest workspace open for --cwd)",
    )
    .option(
      "--new-workspace",
      "Import into a new workspace for --cwd instead of the workspace already open there",
    )
    .option(
      "--label <key=value>",
      "Add label(s) to the agent (can be used multiple times)",
      collectMultiple,
      [],
    );
}

export interface AgentImportOptions extends CommandOptions {
  provider?: string;
  cwd?: string;
  label?: string[];
  workspace?: string;
  newWorkspace?: boolean;
  host?: string;
}

export type AgentImportCommandResult = SingleResult<AgentRunResult>;

function toImportResult(agent: AgentSnapshotPayload): AgentRunResult {
  return {
    agentId: agent.id,
    status: agent.status === "running" ? "running" : "created",
    provider: agent.provider,
    cwd: agent.cwd,
    title: agent.title,
  };
}

function parseImportProvider(provider: string | undefined): string {
  const normalizedProvider = provider?.trim();
  if (!normalizedProvider) {
    throw {
      code: "MISSING_PROVIDER",
      message: "Provider is required",
      details: "Usage: paseo import --provider <provider> <id>",
    } satisfies CommandError;
  }

  return normalizedProvider;
}

function parseImportLabels(labelFlags: string[] | undefined): Record<string, string> {
  const labels: Record<string, string> = {};
  if (!labelFlags) {
    return labels;
  }

  for (const labelFlag of labelFlags) {
    const eqIndex = labelFlag.indexOf("=");
    if (eqIndex === -1) {
      throw {
        code: "INVALID_LABEL",
        message: `Invalid label format: ${labelFlag}`,
        details: "Labels must be in key=value format",
      } satisfies CommandError;
    }

    const key = labelFlag.slice(0, eqIndex).trim();
    if (!key) {
      throw {
        code: "INVALID_LABEL",
        message: `Invalid label format: ${labelFlag}`,
        details: "Labels must include a non-empty key in key=value format",
      } satisfies CommandError;
    }

    labels[key] = labelFlag.slice(eqIndex + 1);
  }

  return labels;
}

export function resolveImportCwd(explicitCwd: string | undefined, defaultCwd: string): string {
  const cwd = explicitCwd?.trim() ?? defaultCwd;
  if (!cwd.trim()) {
    throw {
      code: "INVALID_CWD",
      message: "--cwd cannot be empty",
      details: "Provide a working directory path or omit --cwd",
    } satisfies CommandError;
  }
  return cwd;
}

interface ImportPlacement {
  workspaceId?: string;
  newWorkspace?: true;
}

export function resolveImportPlacement(options: AgentImportOptions): ImportPlacement {
  const workspaceId = options.workspace?.trim();
  if (options.workspace !== undefined && !workspaceId) {
    throw {
      code: "INVALID_OPTIONS",
      message: "--workspace cannot be empty",
      details: "Provide a workspace ID or omit --workspace",
    } satisfies CommandError;
  }
  if (workspaceId && options.newWorkspace) {
    throw {
      code: "INVALID_OPTIONS",
      message: "--new-workspace and --workspace cannot be combined",
      details: "Select an existing workspace or explicitly create a new one",
    } satisfies CommandError;
  }
  if (workspaceId) return { workspaceId };
  if (options.newWorkspace) return { newWorkspace: true };
  return {};
}

// The daemon requires the import cwd to match a requested workspace, so an
// import into an existing workspace defaults to that workspace's directory.
async function resolveImportTargetCwd(
  client: RunWorkspaceLookupClient,
  explicitCwd: string | undefined,
  placement: ImportPlacement,
): Promise<string> {
  if (explicitCwd) return explicitCwd;
  if (placement.workspaceId) {
    return (await resolveExistingRunWorkspace(client, placement.workspaceId)).cwd;
  }
  return process.cwd();
}

export async function runImportCommand(
  sessionIdArg: string,
  options: AgentImportOptions,
  _command: Command,
): Promise<AgentImportCommandResult> {
  const sessionId = sessionIdArg.trim();
  if (!sessionId) {
    throw {
      code: "MISSING_SESSION_ID",
      message: "Session ID is required",
      details: "Usage: paseo import --provider <provider> <id>",
    } satisfies CommandError;
  }

  const provider = parseImportProvider(options.provider);
  const placement = resolveImportPlacement(options);
  const explicitCwd =
    options.cwd === undefined ? undefined : resolveImportCwd(options.cwd, process.cwd());

  const labels = parseImportLabels(options.label);
  const client = await connectToDaemon({ target: options.daemonTarget });

  try {
    const cwd = await resolveImportTargetCwd(client, explicitCwd, placement);
    const agent = await client.importAgent({
      provider,
      sessionId,
      cwd,
      ...placement,
      ...(Object.keys(labels).length > 0 ? { labels } : {}),
    });

    await client.close();

    return {
      type: "single",
      data: toImportResult(agent),
      schema: agentRunSchema,
    };
  } catch (err) {
    await client.close().catch(() => {});

    if (err && typeof err === "object" && "code" in err) {
      throw err;
    }

    const message = err instanceof Error ? err.message : String(err);
    throw {
      code: "AGENT_IMPORT_FAILED",
      message: `Failed to import agent: ${message}`,
    } satisfies CommandError;
  }
}
