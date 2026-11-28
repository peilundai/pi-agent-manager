import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encodeWorkspaceDirectory,
  PiSessionRepository,
  type ArchiveStore,
  type WatchDirectory,
  WATCH_RETRY_MAX_MS,
  WATCH_RETRY_MIN_MS,
} from "../src/pi/session-repository";

class FakeWatcher extends EventEmitter {
  closed = false;

  constructor(
    readonly directory: string,
    readonly listener: (event: string, filename: string | null) => void,
  ) {
    super();
  }

  close(): void {
    this.closed = true;
  }
}

function fakeWatch(): { watch: WatchDirectory; watchers: FakeWatcher[]; open: () => FakeWatcher[]; directories: () => string[] } {
  const watchers: FakeWatcher[] = [];
  return {
    watchers,
    open: () => watchers.filter((watcher) => !watcher.closed),
    directories: () => watchers.filter((watcher) => !watcher.closed).map((watcher) => watcher.directory).sort(),
    watch: (directory, listener) => {
      const watcher = new FakeWatcher(directory, listener);
      watchers.push(watcher);
      return watcher;
    },
  };
}

class MemoryArchiveStore implements ArchiveStore {
  ids: string[];

  constructor(ids: string[] = []) {
    this.ids = ids;
  }

  read(): readonly string[] {
    return this.ids;
  }

  async write(ids: readonly string[]): Promise<void> {
    this.ids = [...ids];
  }
}

const temporaryRoots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-agent-manager-"));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("PiSessionRepository", () => {
  it("lists only matching workspace sessions and applies archive metadata", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "project");
    const agentDir = join(root, "agent");
    const sessionDir = join(agentDir, "sessions", encodeWorkspaceDirectory(workspace));
    await mkdir(sessionDir, { recursive: true });

    await writeFile(
      join(sessionDir, "matching.jsonl"),
      [
        JSON.stringify({ type: "session", version: 3, id: "matching", cwd: workspace, timestamp: "2026-08-12T01:00:00.000Z" }),
        JSON.stringify({ type: "message", id: "a", parentId: null, timestamp: "x", message: { role: "user", content: "Fix login race", timestamp: 1 } }),
      ].join("\n"),
    );
    await writeFile(
      join(sessionDir, "other.jsonl"),
      JSON.stringify({ type: "session", version: 3, id: "other", cwd: join(root, "different") }),
    );

    const archiveStore = new MemoryArchiveStore(["matching"]);
    const repository = new PiSessionRepository({ agentDir, archiveStore });
    const sessions = await repository.list(workspace);

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ id: "matching", title: "Fix login race", archived: true, status: "stopped" });
  });

  it("watches the same physical directory it lists when the workspace is a symlink", async () => {
    const root = await realpath(await temporaryRoot());
    const workspace = join(root, "project");
    const link = join(root, "link");
    await mkdir(workspace);
    await symlink(workspace, link, "dir");
    const agentDir = join(root, "agent");
    const sessionDir = join(agentDir, "sessions", encodeWorkspaceDirectory(workspace));
    await mkdir(sessionDir, { recursive: true });

    const repository = new PiSessionRepository({ agentDir });
    let seen = false;
    const watcher = repository.watch(link, () => {
      seen = true;
    });
    // macOS's fs.watch (FSEvents) starts asynchronously and can miss a write made right
    // after watch() returns, so keep rewriting the file until the watcher reports it.
    const transcript = JSON.stringify({ type: "session", version: 3, id: "new", cwd: workspace, timestamp: "2026-08-12T01:00:00.000Z" });
    for (let attempt = 0; !seen && attempt < 40; attempt += 1) {
      await writeFile(join(sessionDir, "new.jsonl"), transcript);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    watcher.dispose();
    expect(seen).toBe(true);
    expect((await repository.list(link)).map((session) => session.id)).toEqual(["new"]);
  });

  it("re-arms a watcher that errors instead of throwing", async () => {
    const root = await temporaryRoot();
    const sessionDir = join(root, "sessions");
    await mkdir(sessionDir);
    const fake = fakeWatch();
    const repository = new PiSessionRepository({ sessionDir, watchDirectory: fake.watch });
    let changes = 0;
    vi.useFakeTimers();
    const watcher = repository.watch(root, () => {
      changes += 1;
    });

    const [first] = fake.open();
    expect(first?.directory).toBe(sessionDir);
    expect(() => first?.emit("error", Object.assign(new Error("EPERM"), { code: "EPERM" }))).not.toThrow();
    expect(first?.closed).toBe(true);
    expect(changes).toBe(1);
    expect(fake.open()).toEqual([]);
    vi.advanceTimersByTime(WATCH_RETRY_MIN_MS);
    expect(fake.open().map((open) => open.directory)).toEqual([sessionDir]);

    // A late error from the discarded watcher is still handled and ignored.
    expect(() => first?.emit("error", new Error("late"))).not.toThrow();
    expect(changes).toBe(1);

    watcher.dispose();
    expect(fake.open()).toEqual([]);
  });

  it("backs off while a watcher keeps erroring, and resets once it works", async () => {
    const root = await temporaryRoot();
    const sessionDir = join(root, "sessions");
    await mkdir(sessionDir);
    const fake = fakeWatch();
    const repository = new PiSessionRepository({ sessionDir, watchDirectory: fake.watch });
    let changes = 0;
    vi.useFakeTimers();
    const watcher = repository.watch(root, () => {
      changes += 1;
    });

    // Each consecutive error waits twice as long before re-arming, up to the cap.
    const delays: number[] = [];
    let delay = WATCH_RETRY_MIN_MS;
    for (let attempt = 0; attempt < 7; attempt += 1) {
      fake.open()[0]?.emit("error", new Error("EPERM"));
      expect(fake.open()).toEqual([]);
      vi.advanceTimersByTime(delay - 1);
      expect(fake.open()).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(fake.open()).toHaveLength(1);
      delays.push(delay);
      delay = Math.min(delay * 2, WATCH_RETRY_MAX_MS);
    }
    expect(delays.at(-1)).toBe(WATCH_RETRY_MAX_MS);
    expect(fake.watchers).toHaveLength(8);
    expect(changes).toBe(7);

    // An event from a working watcher resets the backoff.
    fake.open()[0]?.listener("change", "new.jsonl");
    fake.open()[0]?.emit("error", new Error("EPERM"));
    vi.advanceTimersByTime(WATCH_RETRY_MIN_MS);
    expect(fake.open()).toHaveLength(1);

    // Disposing cancels a pending re-arm.
    fake.open()[0]?.emit("error", new Error("EPERM"));
    watcher.dispose();
    vi.advanceTimersByTime(WATCH_RETRY_MAX_MS);
    expect(fake.open()).toEqual([]);
  });

  it("watches a session directory that is created after watch() starts", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "project");
    await mkdir(workspace);
    const agentDir = join(root, "agent");
    await mkdir(agentDir);
    const physical = await realpath(workspace);
    const sessionsRoot = join(agentDir, "sessions");
    const sessionDir = join(sessionsRoot, encodeWorkspaceDirectory(physical));
    const fake = fakeWatch();
    const repository = new PiSessionRepository({ agentDir, watchDirectory: fake.watch });
    let changes = 0;
    const watcher = repository.watch(workspace, () => {
      changes += 1;
    });

    // Neither `sessions/` nor `session/` exists, so both wait on the agent directory.
    expect(fake.directories()).toEqual([agentDir, agentDir]);

    await mkdir(sessionsRoot);
    for (const open of fake.open()) open.listener("rename", "sessions");
    expect(fake.directories()).toEqual([agentDir, sessionsRoot]);
    expect(changes).toBe(0);

    await mkdir(sessionDir);
    fake.open().find((open) => open.directory === sessionsRoot)?.listener("rename", encodeWorkspaceDirectory(physical));
    expect(fake.directories()).toEqual([agentDir, sessionDir]);
    expect(changes).toBe(1);

    fake.open().find((open) => open.directory === sessionDir)?.listener("change", "new.jsonl");
    expect(changes).toBe(2);

    // When the directory is removed, the watcher falls back to waiting for it again.
    await rm(sessionDir, { recursive: true });
    fake.open().find((open) => open.directory === sessionDir)?.listener("rename", encodeWorkspaceDirectory(physical));
    expect(fake.directories()).toEqual([agentDir, sessionsRoot]);
    expect(changes).toBe(3);

    watcher.dispose();
    expect(fake.open()).toEqual([]);
  });

  it("stops quietly when no ancestor of the session directory can be watched", async () => {
    const root = await temporaryRoot();
    const repository = new PiSessionRepository({
      sessionDir: join(root, "missing", "sessions"),
      watchDirectory: () => {
        throw new Error("EMFILE");
      },
    });
    const watcher = repository.watch(root, () => undefined);
    expect(() => watcher.dispose()).not.toThrow();
  });

  it("keeps retrying when no watcher can be started, until one can", async () => {
    const root = await temporaryRoot();
    const sessionDir = join(root, "sessions");
    await mkdir(sessionDir);
    const fake = fakeWatch();
    let failures = 2;
    const repository = new PiSessionRepository({
      sessionDir,
      watchDirectory: (directory, listener) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error("EMFILE");
        }
        return fake.watch(directory, listener);
      },
    });
    vi.useFakeTimers();
    const watcher = repository.watch(root, () => undefined);

    // The first attempt tries the directory and its ancestor; both fail, so a retry is scheduled.
    expect(fake.open()).toEqual([]);
    vi.advanceTimersByTime(WATCH_RETRY_MIN_MS);
    expect(fake.directories()).toEqual([sessionDir]);

    watcher.dispose();
    expect(fake.open()).toEqual([]);
  });

  it("ignores ancestor events that are not on the way to the session directory", async () => {
    const root = await temporaryRoot();
    const sessionDir = join(root, "agent", "sessions");
    const fake = fakeWatch();
    const repository = new PiSessionRepository({ sessionDir, watchDirectory: fake.watch });
    let changes = 0;
    const watcher = repository.watch(root, () => {
      changes += 1;
    });
    expect(fake.directories()).toEqual([root]);
    const [ancestor] = fake.open();

    // An unrelated entry appearing in the ancestor does not move the watcher.
    await mkdir(join(root, "agent"));
    ancestor?.listener("rename", "unrelated.txt");
    expect(fake.open()).toEqual([ancestor]);

    // The entry on the way to the target does.
    ancestor?.listener("rename", "agent");
    expect(fake.directories()).toEqual([join(root, "agent")]);
    expect(changes).toBe(0);

    watcher.dispose();
  });

  it("follows the session location from the environment Pi runs with", async () => {
    // The workspace exists here, so list() compares real paths (macOS tmp is under /private).
    const root = await realpath(await temporaryRoot());
    const workspace = join(root, "project");
    const shellSessions = join(root, "shell-sessions");
    await mkdir(workspace, { recursive: true });
    await mkdir(shellSessions, { recursive: true });
    await writeFile(
      join(shellSessions, "a.jsonl"),
      JSON.stringify({ type: "session", version: 3, id: "a", cwd: workspace, timestamp: "2026-08-12T01:00:00.000Z" }) + "\n",
    );
    const repository = new PiSessionRepository({ env: { PI_CODING_AGENT_DIR: join(root, "agent") } });
    expect(await repository.list(workspace)).toEqual([]);
    expect(repository.useEnvironment({ PI_CODING_AGENT_DIR: join(root, "agent"), PI_CODING_AGENT_SESSION_DIR: shellSessions })).toBe(true);
    expect((await repository.list(workspace)).map((session) => session.id)).toEqual(["a"]);
    expect(repository.useEnvironment({ PI_CODING_AGENT_DIR: join(root, "agent"), PI_CODING_AGENT_SESSION_DIR: shellSessions, OTHER: "x" })).toBe(false);
  });

  it("persists sorted archive identifiers", async () => {
    const archiveStore = new MemoryArchiveStore(["zeta"]);
    const repository = new PiSessionRepository({ agentDir: "/unused", archiveStore });
    await repository.setArchived("alpha", true);
    await repository.setArchived("zeta", false);
    expect(archiveStore.ids).toEqual(["alpha"]);
  });

  it("deletes only a jsonl transcript and its exact sidecar", async () => {
    const root = await temporaryRoot();
    const transcript = join(root, "session.jsonl");
    const sidecar = join(root, "session");
    await writeFile(transcript, "session");
    await mkdir(sidecar);
    await writeFile(join(sidecar, "checkpoint"), "data");
    const repository = new PiSessionRepository({ agentDir: root, archiveStore: new MemoryArchiveStore() });

    await repository.delete({
      id: "session",
      path: transcript,
      cwd: root,
      title: "Session",
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      status: "stopped",
    });

    await expect(stat(transcript)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(sidecar)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(repository.delete({
      id: "bad",
      path: join(root, "bad.txt"),
      cwd: root,
      title: "Bad",
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      status: "stopped",
    })).rejects.toThrow(/jsonl/i);
  });

  it.each([".jsonl", "..jsonl", "...jsonl"])(
    "rejects the dot-segment transcript name %s before deleting anything",
    async (filename) => {
      const root = await temporaryRoot();
      const protectedDirectory = join(root, "sandbox");
      const sessionDirectory = join(protectedDirectory, "sessions");
      const transcript = join(sessionDirectory, filename);
      const sentinel = join(protectedDirectory, "unrelated-session.jsonl");
      await mkdir(sessionDirectory, { recursive: true });
      await writeFile(transcript, "dangerous transcript");
      await writeFile(sentinel, "must survive");
      const repository = new PiSessionRepository({ agentDir: root, archiveStore: new MemoryArchiveStore() });

      await expect(repository.delete({
        id: filename,
        path: transcript,
        cwd: root,
        title: "Dangerous",
        createdAt: 1,
        updatedAt: 1,
        archived: false,
        status: "stopped",
      })).rejects.toThrow(/sidecar|dot.segment/i);

      expect(await readFile(transcript, "utf8")).toBe("dangerous transcript");
      expect(await readFile(sentinel, "utf8")).toBe("must survive");
    },
  );

  it("leaves a readable transcript unchanged while archiving", async () => {
    const root = await temporaryRoot();
    const transcript = join(root, "session.jsonl");
    await writeFile(transcript, "durable transcript");
    const repository = new PiSessionRepository({ agentDir: root, archiveStore: new MemoryArchiveStore() });
    await repository.setArchived("session", true);
    expect(await readFile(transcript, "utf8")).toBe("durable transcript");
  });
});
