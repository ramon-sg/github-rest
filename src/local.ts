/**
 * @file What is on this machine for each issue: local branches and worktrees with `<n>-`,
 * after a `git fetch --prune` so branches already deleted on GitHub are not shown.
 */
import { spawn } from "node:child_process";
import { issueBranchRe } from "./match.js";

/** Local branches and worktrees of an issue. */
export interface Local {
  branches: string[];
  worktrees: Array<{ path: string; branch: string }>;
}

/**
 * Empty local state (outside a checkout of the repo).
 * @returns A new object.
 * @example emptyLocal() // { branches: [], worktrees: [] }
 */
export const emptyLocal = (): Local => ({ branches: [], worktrees: [] });

/**
 * Runs git without blocking, so GitHub can be read meanwhile.
 * @param cwd - Directory.
 * @param args - Arguments.
 * @returns Whether it succeeded and its stdout; never rejects.
 */
function git(
  cwd: string,
  args: string[],
): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const child = spawn("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
    });

    let out = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      out += chunk;
    });
    child.on("error", () => resolve({ ok: false, out }));
    child.on("close", (code) => resolve({ ok: code === 0, out }));
  });
}

/**
 * Worktrees with a branch from `git worktree list --porcelain`.
 * @param porcelain - The output.
 * @returns Path and branch of each one.
 */
function parseWorktrees(
  porcelain: string,
): Array<{ path: string; branch: string }> {
  const found: Array<{ path: string; branch: string }> = [];
  let path = "";
  for (const line of porcelain.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    if (line.startsWith("branch refs/heads/")) {
      found.push({ path, branch: line.slice("branch refs/heads/".length) });
    }
  }

  return found;
}

/**
 * Local branches and worktrees of each issue, after `git fetch --prune origin`.
 * @param numbers - The issues.
 * @param cwd - The checkout.
 * @param warnings - Where the warning is added if the fetch fails.
 * @param fetch - Whether to run the fetch; without it, whoever calls has already done it.
 * @returns `{"<n>": Local}`.
 * @example await localWork([42], "/path/to/clone", [])
 */
export async function localWork(
  numbers: number[],
  cwd: string,
  warnings: string[],
  fetch = true,
): Promise<Record<string, Local>> {
  if (fetch && !(await git(cwd, ["fetch", "-q", "--prune", "origin"])).ok) {
    warnings.push("could not git fetch origin; local branches may be stale.");
  }

  await git(cwd, ["worktree", "prune"]);
  const [refs, list] = await Promise.all([
    git(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]),
    git(cwd, ["worktree", "list", "--porcelain"]),
  ]);

  const heads = refs.out.split("\n").filter(Boolean);
  const worktrees = parseWorktrees(list.out);

  return Object.fromEntries(
    numbers.map((n) => {
      const re = issueBranchRe(n);

      return [
        String(n),
        {
          branches: heads.filter((h) => re.test(h)),
          worktrees: worktrees.filter((w) => re.test(w.branch)),
        },
      ];
    }),
  );
}
