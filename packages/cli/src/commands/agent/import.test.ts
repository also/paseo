import { beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import { addImportOptions, resolveImportCwd, runImportCommand } from "./import.js";

const importAgent = vi.fn();
const fetchWorkspaces = vi.fn();
const close = vi.fn(async () => {});
const connectCalls: unknown[] = [];

vi.mock("../../utils/client.js", () => ({
  connectToDaemon: vi.fn(async (options: unknown) => {
    connectCalls.push(options);
    return {
      importAgent,
      fetchWorkspaces,
      close,
    };
  }),
  getDaemonHost: vi.fn(() => "ws://127.0.0.1:6767"),
}));

describe("resolveImportCwd", () => {
  it("uses the invoking process cwd when --cwd is omitted", () => {
    expect(resolveImportCwd(undefined, "/Volumes/data/dev/rolepai")).toBe(
      "/Volumes/data/dev/rolepai",
    );
  });

  it("uses explicit --cwd when provided", () => {
    expect(resolveImportCwd(" /tmp/project ", "/Volumes/data/dev/rolepai")).toBe("/tmp/project");
  });

  it("rejects an empty explicit --cwd", () => {
    expect(() => resolveImportCwd("  ", "/Volumes/data/dev/rolepai")).toThrow(
      expect.objectContaining({
        code: "INVALID_CWD",
      }),
    );
  });

  it("accepts pi as an import provider", async () => {
    importAgent.mockResolvedValueOnce({
      id: "agent-1",
      status: "idle",
      provider: "pi",
      cwd: "/tmp/project",
      title: "Imported Pi session",
    });

    const result = await runImportCommand(
      "pi-session-1",
      {
        daemonTarget: { kind: "endpoint", host: "example.test:12345" },
        provider: "pi",
        cwd: "/tmp/project",
      },
      {} as never,
    );

    expect(importAgent).toHaveBeenCalledWith({
      provider: "pi",
      sessionId: "pi-session-1",
      cwd: "/tmp/project",
    });
    expect(result.data.provider).toBe("pi");
  });
});

describe("addImportOptions", () => {
  it("parses --new-workspace as a flag that leaves the session ID positional", () => {
    const command = addImportOptions(new Command("import")).exitOverride();
    command.parse(["--provider", "claude", "--new-workspace", "session-1"], { from: "user" });

    expect(command.args).toEqual(["session-1"]);
    expect(command.opts()).toMatchObject({ provider: "claude", newWorkspace: true });
  });
});

describe("runImportCommand workspace placement", () => {
  const daemonTarget = { kind: "endpoint", host: "example.test:12345" } as const;
  const importedAgent = {
    id: "agent-1",
    status: "idle",
    provider: "claude",
    cwd: "/tmp/project",
    title: "Imported session",
  };

  beforeEach(() => {
    importAgent.mockReset();
    fetchWorkspaces.mockReset();
    connectCalls.length = 0;
  });

  it("imports into a new workspace for cwd with --new-workspace", async () => {
    importAgent.mockResolvedValueOnce(importedAgent);

    await runImportCommand(
      "session-1",
      { daemonTarget, provider: "claude", cwd: "/tmp/project", newWorkspace: true },
      {} as never,
    );

    expect(importAgent).toHaveBeenCalledWith({
      provider: "claude",
      sessionId: "session-1",
      cwd: "/tmp/project",
      newWorkspace: true,
    });
  });

  it("imports into an existing workspace in that workspace's directory", async () => {
    fetchWorkspaces.mockResolvedValueOnce({
      entries: [
        { id: "ws-other", workspaceDirectory: "/tmp/other" },
        { id: "ws-1", workspaceDirectory: "/tmp/project" },
      ],
      pageInfo: { nextCursor: null },
    });
    importAgent.mockResolvedValueOnce(importedAgent);

    await runImportCommand(
      "session-1",
      { daemonTarget, provider: "claude", workspace: " ws-1 " },
      {} as never,
    );

    expect(importAgent).toHaveBeenCalledWith({
      provider: "claude",
      sessionId: "session-1",
      cwd: "/tmp/project",
      workspaceId: "ws-1",
    });
  });

  it("keeps an explicit --cwd alongside --workspace", async () => {
    importAgent.mockResolvedValueOnce(importedAgent);

    await runImportCommand(
      "session-1",
      { daemonTarget, provider: "claude", cwd: "/tmp/project/sub", workspace: "ws-1" },
      {} as never,
    );

    expect(fetchWorkspaces).not.toHaveBeenCalled();
    expect(importAgent).toHaveBeenCalledWith({
      provider: "claude",
      sessionId: "session-1",
      cwd: "/tmp/project/sub",
      workspaceId: "ws-1",
    });
  });

  it("reports a missing workspace without importing", async () => {
    fetchWorkspaces.mockResolvedValueOnce({ entries: [], pageInfo: { nextCursor: null } });

    await expect(
      runImportCommand(
        "session-1",
        { daemonTarget, provider: "claude", workspace: "ws-missing" },
        {} as never,
      ),
    ).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" });
    expect(importAgent).not.toHaveBeenCalled();
  });

  it("rejects --workspace with --new-workspace before connecting", async () => {
    await expect(
      runImportCommand(
        "session-1",
        { daemonTarget, provider: "claude", workspace: "ws-1", newWorkspace: true },
        {} as never,
      ),
    ).rejects.toMatchObject({ code: "INVALID_OPTIONS" });
    expect(connectCalls).toHaveLength(0);
  });

  it("rejects an empty --workspace", async () => {
    await expect(
      runImportCommand(
        "session-1",
        { daemonTarget, provider: "claude", workspace: "  " },
        {} as never,
      ),
    ).rejects.toMatchObject({ code: "INVALID_OPTIONS" });
    expect(connectCalls).toHaveLength(0);
  });
});
