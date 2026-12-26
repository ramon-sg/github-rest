/**
 * @file PRs over REST: read, find by branch, create and edit, with the state as `gh pr view`
 * (`OPEN`, `CLOSED`, `MERGED`).
 */
import { failure, ghApi, ghGetAll, PAGE_SIZE } from "./gh.js";
import { MAX_ISSUE_PAGES } from "./issues.js";
import { sameRepo, splitRepo } from "./repo.js";
import type { RestPrCommit, RestPull } from "./types.js";

/** State of a PR as `gh pr view` gives it. */
export type PrState = "OPEN" | "CLOSED" | "MERGED";

/** A PR with what the package uses. */
export interface Pr {
  number: number;
  state: PrState;
  draft: boolean;
  branch: string;
  head: string;
  fork: boolean;
  title: string;
  body: string;
  baseRepo: string;
  url: string;
}

/** How many PRs are looked at per branch (as in the extension). */
export const PRS_PER_BRANCH = 20;

/**
 * A REST PR with the state of `gh pr view`: `MERGED` if it has `merged_at`.
 * @param raw - The REST PR.
 * @returns The PR.
 * @example toPr(raw).state // "MERGED"
 */
export function toPr(raw: RestPull): Pr {
  const merged = raw.merged_at !== null;

  return {
    number: raw.number,
    state: merged ? "MERGED" : raw.state === "open" ? "OPEN" : "CLOSED",
    draft: raw.draft ?? false,
    branch: raw.head.ref,
    head: raw.head.sha,
    fork:
      raw.head.repo === null ||
      !sameRepo(raw.head.repo.full_name, raw.base.repo.full_name),
    title: raw.title,
    body: raw.body ?? "",
    baseRepo: raw.base.repo.full_name,
    url: raw.html_url,
  };
}

/**
 * What `pr find` and `pr view` print: the fields of `gh pr … --json`.
 * @param pr - The PR.
 * @returns Its fields.
 * @example prView(pr).headRefOid
 */
export const prView = (pr: Pr) => ({
  number: pr.number,
  state: pr.state,
  isDraft: pr.draft,
  headRefOid: pr.head,
  title: pr.title,
  body: pr.body,
  url: pr.url,
});

/**
 * A PR by number.
 * @param repo - `owner/repo`.
 * @param n - Number.
 * @returns The PR, or null if it does not exist.
 * @throws GitHubError if GitHub fails for another reason.
 * @example await getPr("acme/widgets", 7)
 */
export async function getPr(repo: string, n: number): Promise<Pr | null> {
  const res = await ghApi("GET", `repos/${repo}/pulls/${n}`);
  if (res.status === 404) return null;
  if (!res.ok) throw failure(res, `could not read PR #${n}`);

  return toPr(res.data as RestPull);
}

/**
 * The PRs of a branch of the repo (not from forks), newest to oldest.
 * @param repo - `owner/repo`.
 * @param branch - The branch.
 * @returns The PRs and whether the list was cut at `PRS_PER_BRANCH`.
 * @throws GitHubError if GitHub fails.
 * @example await findPrs("acme/widgets", "feat/42-x")
 */
export async function findPrs(
  repo: string,
  branch: string,
): Promise<{ prs: Pr[]; truncated: boolean }> {
  const head = encodeURIComponent(`${splitRepo(repo).owner}:${branch}`);
  const res = await ghApi(
    "GET",
    `repos/${repo}/pulls?head=${head}&state=all&per_page=${PRS_PER_BRANCH}`,
  );

  if (!res.ok || !Array.isArray(res.data)) {
    throw failure(res, `could not search the PRs of ${branch}`);
  }

  return {
    prs: (res.data as RestPull[]).map(toPr),
    truncated: res.data.length >= PRS_PER_BRANCH,
  };
}

/**
 * The newest PR of a branch.
 * @param repo - `owner/repo`.
 * @param branch - The branch.
 * @returns The PR, or null if the branch has none.
 * @throws GitHubError if GitHub fails.
 * @example await findPr("acme/widgets", "feat/42-x")
 */
export async function findPr(repo: string, branch: string): Promise<Pr | null> {
  return (await findPrs(repo, branch)).prs[0] ?? null;
}

/** Filters of `listPrs`. */
export interface PrFilter {
  state?: "open" | "closed" | "all";
  limit?: number;
}

/** PRs `listPrs` returns when no limit is given. */
export const DEFAULT_PR_LIMIT = 100;

/**
 * The PRs of the repo, forks included, newest first, read page by page until `limit` PRs
 * or `MAX_ISSUE_PAGES` pages were read.
 * @param repo - `owner/repo`.
 * @param filter - State (open by default) and limit.
 * @returns The PRs and whether the page ceiling or a failed later page cut the list short.
 * @throws GitHubError if the first page fails.
 * @example await listPrs("acme/widgets", { state: "all", limit: Infinity })
 */
export async function listPrs(
  repo: string,
  filter: PrFilter = {},
): Promise<{ prs: Pr[]; truncated: boolean }> {
  const limit = filter.limit ?? DEFAULT_PR_LIMIT;
  const state = filter.state ?? "open";
  const prs: Pr[] = [];
  for (let page = 1; page <= MAX_ISSUE_PAGES; page += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- whether there is a next page depends on this one
    const res = await ghApi(
      "GET",
      `repos/${repo}/pulls?state=${state}&per_page=${PAGE_SIZE}&page=${page}`,
    );

    if (!res.ok || !Array.isArray(res.data)) {
      if (page === 1) throw failure(res, `could not list the PRs of ${repo}`);

      return { prs, truncated: true };
    }

    for (const raw of res.data as RestPull[]) {
      prs.push(toPr(raw));
      if (prs.length >= limit) return { prs, truncated: false };
    }

    if (res.data.length < PAGE_SIZE) return { prs, truncated: false };
  }

  return { prs, truncated: true };
}

/** What is needed to open a PR. */
export interface NewPr {
  head: string;
  base: string;
  title: string;
  body: string;
  draft?: boolean;
}

/**
 * Opens a PR.
 * @param repo - `owner/repo`.
 * @param pr - Head, base, title, body and whether it is a draft.
 * @returns Number and URL.
 * @throws GitHubError if GitHub fails.
 * @example await createPr("acme/widgets", { head: "feat/42-x", base: "main", title: "T", body: "", draft: true })
 */
export async function createPr(
  repo: string,
  pr: NewPr,
): Promise<{ number: number; url: string }> {
  const res = await ghApi("POST", `repos/${repo}/pulls`, {
    head: pr.head,
    base: pr.base,
    title: pr.title,
    body: pr.body,
    draft: pr.draft ?? false,
  });

  if (!res.ok) throw failure(res, `could not open the PR for ${pr.head}`);
  const raw = res.data as RestPull;

  return { number: raw.number, url: raw.html_url };
}

/** Changes to a PR. */
export interface PrChange {
  title?: string;
  body?: string;
  state?: "open" | "closed";
}

/**
 * Changes the title, body or state of a PR.
 * @param repo - `owner/repo`.
 * @param n - Number.
 * @param change - What changes.
 * @throws GitHubError if GitHub fails.
 * @example await updatePr("acme/widgets", 9, { state: "open" })
 */
export async function updatePr(
  repo: string,
  n: number,
  change: PrChange,
): Promise<void> {
  const res = await ghApi("PATCH", `repos/${repo}/pulls/${n}`, change);
  if (!res.ok) throw failure(res, `could not edit PR #${n}`);
}

/** A commit of a PR: what it says, who wrote it and when. */
export interface PrCommit {
  sha: string;
  parents: string[];
  message: string;
  author: { name: string; email: string; date: string } | null;
  committedAt: string | null;
}

/** Pages of commits read at most: GitHub lists up to 250 commits of a PR. */
const MAX_COMMIT_PAGES = 3;

/**
 * The commits of a PR, oldest first.
 * @param repo - `owner/repo`.
 * @param n - PR number.
 * @returns The commits and whether the list was cut short.
 * @throws GitHubError if GitHub fails or the PR does not exist.
 * @example await prCommits("acme/widgets", 7)
 */
export async function prCommits(
  repo: string,
  n: number,
): Promise<{ commits: PrCommit[]; truncated: boolean }> {
  const { items, truncated } = await ghGetAll(
    `repos/${repo}/pulls/${n}/commits`,
    MAX_COMMIT_PAGES,
    `the commits of PR #${n}`,
  );

  return {
    commits: (items as RestPrCommit[]).map((raw) => ({
      sha: raw.sha,
      parents: raw.parents.map((parent) => parent.sha),
      message: raw.commit.message,
      author: raw.commit.author,
      committedAt: raw.commit.committer?.date ?? null,
    })),
    truncated,
  };
}
