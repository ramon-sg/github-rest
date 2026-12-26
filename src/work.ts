/**
 * @file The work of one or more issues, with gh issue-work's JSON contract, built over REST:
 * the issue, its timeline, the repo's branches with `<n>-` and the PRs of each. Branches
 * linked in the issue's Development panel are not read: only the other API has them.
 */
import { GH_MISSING, ghApi, ghGetAll, GitHubError } from "./gh.js";
import { fetchIssue } from "./issues.js";
import { emptyLocal, type Local, localWork } from "./local.js";
import { closesIssue, issueBranchRe, refsIssue } from "./match.js";
import { findPrs, getPr, type Pr, type PrState } from "./pulls.js";
import { isCheckoutOf, sameRepo } from "./repo.js";
import type { RestIssue, RestRepo, RestTimelineEvent } from "./types.js";

/** Page ceiling for the repo's branches (100 per page). */
const MAX_BRANCH_PAGES = 10;

/** Page ceiling for an issue's timeline. */
const MAX_TIMELINE_PAGES = 20;

/** Warning when GitHub does not answer. */
const OFFLINE_WARNING =
  "could not reach GitHub (offline, or no 'gh auth login'?): showing only what is on this machine.";

/** A PR of the issue's work. */
export interface WorkPr {
  number: number;
  state: PrState;
  draft: boolean;
  branch: string;
  head: string;
  fork: boolean;
  closes: boolean;
}

/** A branch of the issue. */
export interface WorkBranch {
  name: string;
  remote: boolean;
  merged: boolean;
}

/** The work of an issue. */
export interface IssueWork {
  number: number;
  state: "OPEN" | "CLOSED";
  assignees: string[];
  work: { prs: WorkPr[]; branches: WorkBranch[] };
  mentions: Array<{ number: number; state: PrState; branch: string }>;
  local: Local;
}

/** An issue in the output: its work, not found, or only the local state (offline). */
export type IssueEntry =
  | IssueWork
  | { number: number; error: "NOT_FOUND" }
  | { number: number; local: Local };

/** The output of `issue-work --json`. */
export interface WorkOutput {
  repo: string;
  defaultBranch: string | null;
  offline?: true;
  issues: IssueEntry[];
}

/** What all issues in one read share. */
interface Context {
  repo: string;
  branches: Promise<string[]>;
  local: Promise<Record<string, Local>>;
  warnings: string[];
}

/**
 * Deduplicated by number and sorted, like jq's `unique_by(.number)`.
 * @param prs - The PRs.
 * @returns The PRs.
 */
const uniqueByNumber = (prs: Pr[]) =>
  [...new Map(prs.map((pr) => [pr.number, pr])).values()].sort(
    (a, b) => a.number - b.number,
  );

/**
 * Reads the timeline of an issue.
 * @param repo - `owner/repo`.
 * @param n - The issue.
 * @returns The events and whether the list was cut short.
 * @throws GitHubError if GitHub fails.
 */
const readTimeline = (repo: string, n: number) =>
  ghGetAll(
    `repos/${repo}/issues/${n}/timeline`,
    MAX_TIMELINE_PAGES,
    `the timeline of issue #${n}`,
  );

/**
 * PRs of this repo that name the issue in its timeline.
 * @param repo - `owner/repo`.
 * @param n - The issue.
 * @param reading - Its timeline, already being read.
 * @param warnings - Where the warning is added if the timeline was cut short.
 * @returns The PRs.
 * @throws GitHubError if GitHub fails.
 */
async function timelinePrs(
  repo: string,
  n: number,
  reading: ReturnType<typeof readTimeline>,
  warnings: string[],
): Promise<Pr[]> {
  const timeline = await reading;
  if (timeline.truncated) {
    warnings.push(`issue #${n}: could not fetch all the mentions.`);
  }

  const suffix = `/repos/${repo}`.toLowerCase();
  const numbers = (timeline.items as RestTimelineEvent[]).flatMap((event) => {
    const source = event.source?.issue;
    const own = source?.repository_url?.toLowerCase().endsWith(suffix) ?? false;

    return event.event === "cross-referenced" &&
      source?.pull_request !== undefined &&
      own
      ? [source.number]
      : [];
  });

  const prs = await Promise.all(
    [...new Set(numbers)].map((number) => getPr(repo, number)),
  );

  return prs.filter(
    (pr): pr is Pr => pr !== null && sameRepo(pr.baseRepo, repo),
  );
}

/**
 * PRs of the repo's branches that belong to the issue.
 * @param repo - `owner/repo`.
 * @param refs - The branches.
 * @param warnings - Where the warning is added if a branch has too many PRs.
 * @returns The PRs.
 * @throws GitHubError if GitHub fails.
 */
async function branchPrs(
  repo: string,
  refs: string[],
  warnings: string[],
): Promise<Pr[]> {
  const found = await Promise.all(refs.map((ref) => findPrs(repo, ref)));
  found.forEach(({ truncated }, k) => {
    if (truncated) {
      warnings.push(
        `branch ${refs[k]} has more than 20 PRs: only looking at the first ones.`,
      );
    }
  });

  return found.flatMap(({ prs }) => prs);
}

/**
 * Builds the work of an issue from what was read, with the extension's rules.
 * @param issue - The issue.
 * @param refs - Repo branches with `<n>-`.
 * @param found - PRs of those branches (`byRef`) and of the timeline (`byTimeline`).
 * @param here - Local state.
 * @returns The work.
 */
function assemble(
  issue: RestIssue,
  refs: string[],
  found: { byRef: Pr[]; byTimeline: Pr[] },
  here: Local,
): IssueWork {
  const n = issue.number;
  const re = issueBranchRe(n);
  const work = uniqueByNumber([...found.byRef, ...found.byTimeline]).filter(
    (pr) => re.test(pr.branch) || refsIssue(pr.body, n),
  );

  const workNumbers = new Set(work.map((pr) => pr.number));
  const merged = new Set(
    work
      .filter((pr) => pr.state === "MERGED" && !pr.fork)
      .map((pr) => pr.branch),
  );

  const open = new Set(
    work.filter((pr) => pr.state === "OPEN").map((pr) => pr.branch),
  );

  const names = [
    ...new Set([
      ...refs,
      ...work.filter((pr) => !pr.fork).map((pr) => pr.branch),
      ...here.branches,
    ]),
  ].sort();

  return {
    number: n,
    state: issue.state === "open" ? "OPEN" : "CLOSED",
    assignees: (issue.assignees ?? []).map(({ login }) => login),
    work: {
      prs: work.map((pr) => ({
        number: pr.number,
        state: pr.state,
        draft: pr.draft,
        branch: pr.branch,
        head: pr.head,
        fork: pr.fork,
        closes: closesIssue(pr.body, n),
      })),
      branches: names.map((name) => ({
        name,
        remote: refs.includes(name),
        merged: merged.has(name) && !open.has(name),
      })),
    },
    mentions: uniqueByNumber(found.byTimeline)
      .filter((pr) => !workNumbers.has(pr.number))
      .map((pr) => ({ number: pr.number, state: pr.state, branch: pr.branch })),
    local: here,
  };
}

/**
 * The work of an issue, or NOT_FOUND.
 * @param ctx - The shared context.
 * @param n - The issue.
 * @returns Its entry.
 * @throws GitHubError if GitHub fails.
 */
async function issueEntry(ctx: Context, n: number): Promise<IssueEntry> {
  const timeline = readTimeline(ctx.repo, n);
  // WHY: if the issue does not exist its timeline fails too, and nobody awaits it.
  timeline.catch(() => {});
  const [branches, issue] = await Promise.all([
    ctx.branches,
    fetchIssue(ctx.repo, n),
  ]);

  if (issue === null) return { number: n, error: "NOT_FOUND" };
  const re = issueBranchRe(n);
  const refs = branches.filter((name) => re.test(name));
  const [byRef, byTimeline] = await Promise.all([
    branchPrs(ctx.repo, refs, ctx.warnings),
    timelinePrs(ctx.repo, n, timeline, ctx.warnings),
  ]);

  return assemble(
    issue,
    refs,
    { byRef, byTimeline },
    (await ctx.local)[String(n)] ?? emptyLocal(),
  );
}

/**
 * Names of the repo's branches.
 * @param repo - `owner/repo`.
 * @param warnings - Where the warning is added if there are too many.
 * @returns The names.
 * @throws GitHubError if GitHub fails.
 */
async function branchNames(
  repo: string,
  warnings: string[],
): Promise<string[]> {
  const { items, truncated } = await ghGetAll(
    `repos/${repo}/branches`,
    MAX_BRANCH_PAGES,
    `the branches of ${repo}`,
  );

  if (truncated) {
    warnings.push(
      `${repo} has more than ${MAX_BRANCH_PAGES * 100} branches: only looking at the first ones.`,
    );
  }

  return (items as Array<{ name: string }>).map((b) => b.name);
}

/**
 * Reads the work of the issues with gh issue-work's contract. The local state (with its
 * `git fetch`) and GitHub are read at the same time. After reading the repo, every call uses
 * its current `full_name`, so a renamed repo still works.
 * @param asked - `owner/repo`, as given.
 * @param numbers - The issues; duplicates are removed and the order is kept.
 * @param opts - `cwd`: the directory, for local state (only if it is a checkout of the repo);
 *   `fetch`: false skips `git fetch`, for a caller that runs its own.
 * @returns The output and the warnings.
 * @throws GitHubError if gh is missing, the repo does not exist or GitHub fails midway.
 * @example await readWork("acme/widgets", [42])
 */
export async function readWork(
  asked: string,
  numbers: number[],
  opts: { cwd?: string; fetch?: boolean } = {},
): Promise<{ output: WorkOutput; warnings: string[] }> {
  const cwd = opts.cwd ?? process.cwd();
  const wanted = [...new Set(numbers)];
  const localWarnings: string[] = [];
  const warnings: string[] = [];
  const local = isCheckoutOf(asked, cwd)
    ? localWork(wanted, cwd, localWarnings, opts.fetch)
    : Promise.resolve({});

  try {
    const output = await readOutput(asked, wanted, local, warnings);
    await local;

    return { output, warnings: [...localWarnings, ...warnings] };
  } finally {
    // WHY: if GitHub failed, the fetch may still be running: never leave it halfway.
    await local;
  }
}

/**
 * The output of `readWork`, with the local state already being read.
 * @param asked - `owner/repo`, as given.
 * @param wanted - The issues, without duplicates.
 * @param local - Local state of each issue.
 * @param warnings - Where the warnings are added.
 * @returns The output.
 * @throws GitHubError if gh is missing, the repo does not exist or GitHub fails midway.
 */
async function readOutput(
  asked: string,
  wanted: number[],
  local: Promise<Record<string, Local>>,
  warnings: string[],
): Promise<WorkOutput> {
  const repoRes = await ghApi("GET", `repos/${asked}`);
  if (repoRes.missingGh) throw new GitHubError(GH_MISSING, 0);
  if (repoRes.status === 404) {
    throw new GitHubError(`repo ${asked} not found.`, 404);
  }

  if (!repoRes.ok) {
    warnings.push(OFFLINE_WARNING);
    const here = await local;
    const issues = wanted.map((n) => ({
      number: n,
      local: here[String(n)] ?? emptyLocal(),
    }));

    return { repo: asked, defaultBranch: null, offline: true, issues };
  }

  const info = repoRes.data as RestRepo;
  const repo = info.full_name;
  const branches = branchNames(repo, warnings);
  const ctx: Context = { repo, branches, local, warnings };
  const issues: IssueEntry[] = [];
  for (const n of wanted) issues.push(await issueEntry(ctx, n));
  // NOTE: with no issues nobody has awaited the branches yet.
  await branches;

  return { repo, defaultBranch: info.default_branch, issues };
}
