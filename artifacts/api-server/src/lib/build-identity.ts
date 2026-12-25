import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const FULL_SHA_RE = /^[0-9a-f]{40}$/;

export type BuildIdentity = {
  commit: string | null;
  source: "release_sha" | "release_source" | "env" | "git" | null;
};

function normalizeSha(value: unknown): string | null {
  const sha = String(value ?? "")
    .trim()
    .toLowerCase();
  return FULL_SHA_RE.test(sha) ? sha : null;
}

function readTextFile(path: string): string | null {
  try {
    if (!existsSync(path)) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function readReleaseSha(cwd: string): string | null {
  return normalizeSha(readTextFile(resolve(cwd, "RELEASE_SHA")));
}

function readReleaseSourceCommit(cwd: string): string | null {
  const raw = readTextFile(resolve(cwd, "RELEASE_SOURCE.json"));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { commit?: unknown; sha?: unknown };
    return normalizeSha(parsed.commit ?? parsed.sha);
  } catch {
    return null;
  }
}

function readGitHead(cwd: string): string | null {
  try {
    return normalizeSha(
      execFileSync("git", ["rev-parse", "HEAD"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } catch {
    return null;
  }
}

/**
 * Resolve the running artifact identity without exposing environment values.
 * Prefer the release stamp written next to the process cwd so a checkout SHA
 * cannot masquerade as the deployed artifact.
 */
export function readBuildIdentity(
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
  } = {},
): BuildIdentity {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;

  const releaseSha = readReleaseSha(cwd);
  if (releaseSha) return { commit: releaseSha, source: "release_sha" };

  const releaseSource = readReleaseSourceCommit(cwd);
  if (releaseSource) return { commit: releaseSource, source: "release_source" };

  const fromEnv =
    normalizeSha(env.VALUEOR_BUILD_COMMIT) ?? normalizeSha(env.WEBHOOK_BUILD_COMMIT);
  if (fromEnv) return { commit: fromEnv, source: "env" };

  const gitHead = readGitHead(cwd);
  if (gitHead) return { commit: gitHead, source: "git" };

  return { commit: null, source: null };
}

export function readBuildCommit(options?: { cwd?: string; env?: NodeJS.ProcessEnv }): string | null {
  return readBuildIdentity(options).commit;
}
