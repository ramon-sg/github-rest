// Tests of `github-rest issue …` and `github-rest pr …` against the fake gh.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { headQuery, issue, pull, sandbox } from "./helpers.mjs";

test("issue view: the fields of gh --json", () => {
  const s = sandbox();
  s.route(
    "GET repos/acme/widgets/issues/42",
    issue(42, { labels: ["docs", { name: "bug" }] }),
  );
  const r = s.run(s.repo, ["issue", "view", "42"]);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.json(), {
    number: 42,
    title: "Issue 42",
    state: "OPEN",
    body: "",
    url: "https://github.com/acme/widgets/issues/42",
    labels: [{ name: "docs" }, { name: "bug" }],
    assignees: [{ login: "ana" }],
    stateReason: null,
  });
});

test("issue view: a missing issue and a PR number exit with 1", () => {
  const s = sandbox();
  assert.equal(s.run(s.repo, ["issue", "view", "42"]).status, 1);
  s.route("GET repos/acme/widgets/issues/7", issue(7, { pull_request: {} }));
  const r = s.run(s.repo, ["issue", "view", "7"]);
  assert.equal(r.status, 1);
  assert.match(r.err, /issue #7 does not exist/);
});

test("issue assign: @me is the gh account", () => {
  const s = sandbox();
  s.route("GET user", { login: "ramon" });
  s.route(
    "POST repos/acme/widgets/issues/42/assignees",
    issue(42, { assignees: [{ login: "Ramon" }, { login: "ana" }] }),
    201,
  );
  const r = s.run(s.repo, ["issue", "assign", "42", "@me", "ana"]);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(s.calls().at(-1), {
    method: "POST",
    path: "repos/acme/widgets/issues/42/assignees",
    body: { assignees: ["ramon", "ana"] },
  });
});

test("issue assign: someone GitHub ignored exits with 1", () => {
  const s = sandbox();
  s.route("POST repos/acme/widgets/issues/42/assignees", issue(42), 201);
  const r = s.run(s.repo, ["issue", "assign", "42", "ana", "bob"]);
  assert.equal(r.status, 1);
  assert.match(
    r.err,
    /could not assign bob to issue #42 \(GitHub ignored it\)/,
  );
});

test("without gh in PATH: exits with 1 and says so", () => {
  const s = sandbox();
  const PATH = s.pathWithoutGh();
  for (const args of [
    ["issue", "view", "42"],
    ["issue-work", "42", "--json"],
  ]) {
    const r = s.run(s.repo, args, { PATH });
    assert.equal(r.status, 1, `${args.join(" ")}: ${r.out}${r.err}`);
    assert.match(r.err, /gh not found in PATH/);
    assert.equal(r.out, "");
  }
});

test("issue assign: if it can't tell who you are, exits with 1", () => {
  const s = sandbox();
  s.route(
    "GET user",
    { message: "GitHub access to /user is not enabled for this session" },
    403,
  );
  assert.equal(s.run(s.repo, ["issue", "assign", "42", "@me"]).status, 1);
});

test("pr find: the newest PR of the branch, or null", () => {
  const s = sandbox();
  s.route(headQuery("feat/42-a"), [
    pull(8, "OPEN", "feat/42-a", "Closes #42"),
    pull(5, "MERGED", "feat/42-a"),
  ]);
  const r = s.run(s.repo, ["pr", "find", "feat/42-a"]);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.json(), {
    number: 8,
    state: "OPEN",
    isDraft: false,
    headRefOid: "oid8",
    title: "PR 8",
    body: "Closes #42",
    url: "https://github.com/acme/widgets/pull/8",
  });
  s.route(headQuery("feat/42-b"), []);
  assert.equal(s.run(s.repo, ["pr", "find", "feat/42-b"]).out.trim(), "null");
});

test("pr view: MERGED comes from merged_at", () => {
  const s = sandbox();
  s.route(
    "GET repos/acme/widgets/pulls/5",
    pull(5, "MERGED", "feat/42-a", "hello"),
  );
  assert.equal(s.run(s.repo, ["pr", "view", "5"]).json().state, "MERGED");
  assert.equal(s.run(s.repo, ["pr", "view", "6"]).status, 1);
});

test("pr view: isDraft says whether the PR is a draft", () => {
  const s = sandbox();
  s.route(
    "GET repos/acme/widgets/pulls/7",
    pull(7, "OPEN", "feat/42-a", "", { draft: true }),
  );
  assert.equal(s.run(s.repo, ["pr", "view", "7"]).json().isDraft, true);
});

test("pr create: draft via POST and the URL on stdout", () => {
  const s = sandbox();
  s.route("POST repos/acme/widgets/pulls", pull(9, "OPEN", "feat/42-a"), 201);
  const r = s.run(s.repo, [
    "pr",
    "create",
    "--draft",
    "--base",
    "main",
    "--head",
    "feat/42-a",
    "--title",
    "T",
    "--body",
    "Closes #42",
  ]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.out.trim(), "https://github.com/acme/widgets/pull/9");
  assert.deepEqual(s.calls().at(-1).body, {
    head: "feat/42-a",
    base: "main",
    title: "T",
    body: "Closes #42",
    draft: true,
  });
});

test("pr edit: body from a file, and reopen", () => {
  const s = sandbox();
  s.route("PATCH repos/acme/widgets/pulls/9", pull(9, "OPEN", "feat/42-a"));
  const file = `${s.tmp}/body.md`;
  writeFileSync(file, "Part of #42");
  assert.equal(
    s.run(s.repo, ["pr", "edit", "9", "--body-file", file, "--reopen"]).status,
    0,
  );
  assert.deepEqual(s.calls().at(-1).body, {
    body: "Part of #42",
    state: "open",
  });
});

test("pr edit: title", () => {
  const s = sandbox();
  s.route("PATCH repos/acme/widgets/pulls/9", pull(9, "OPEN", "feat/42-a"));
  const r = s.run(s.repo, ["pr", "edit", "9", "--title", "Add the thing"]);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(s.calls().at(-1).body, { title: "Add the thing" });
});

test("usage: exits with 2", () => {
  const s = sandbox();
  for (const args of [
    ["pr", "create", "--head", "x"],
    ["pr", "edit", "9"],
    ["issue", "view", "4x"],
    ["nope"],
    ["pr", "find"],
    ["issue", "view", "1", "--nope"],
  ]) {
    assert.equal(s.run(s.repo, args).status, 2, args.join(" "));
  }
  const help = s.run(s.repo, ["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.out, /github-rest pr create/);
});

test("--version prints the package version, also next to a command", () => {
  const s = sandbox();
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  for (const args of [["--version"], ["issue", "view", "1", "--version"]]) {
    const r = s.run(s.repo, args);
    assert.equal(r.status, 0, args.join(" "));
    assert.equal(r.out, `${version}\n`);
  }
  assert.deepEqual(s.calls(), []);
});

test("-v is not a flag: a command with it fails instead of printing the version", () => {
  const s = sandbox();
  const r = s.run(s.repo, ["issue", "edit", "5", "--close", "-v"]);
  assert.equal(r.status, 2);
  assert.equal(r.out, "");
  assert.deepEqual(s.calls(), []);
});

test("repo: -R wins; outside a checkout and without -R exits with 1", () => {
  const s = sandbox();
  s.route("GET repos/other/thing/issues/1", issue(1));
  assert.equal(
    s.run(s.outside, ["issue", "view", "1", "-R", "other/thing"]).status,
    0,
  );
  const r = s.run(s.outside, ["issue", "view", "1"]);
  assert.equal(r.status, 1);
  assert.match(r.err, /can't tell which repo/);
  assert.equal(
    s.run(s.outside, ["issue", "view", "1", "-R", "noslash"]).status,
    2,
  );
});

test("pr create: a title and body that start with a dash arrive unchanged", () => {
  const s = sandbox();
  s.route("POST repos/acme/widgets/pulls", pull(9, "OPEN", "feat/42-a"), 201);
  const r = s.run(s.repo, [
    "pr",
    "create",
    "--head",
    "feat/42-a",
    "--base",
    "main",
    "--title",
    "-x",
    "--body",
    "- [ ] item",
  ]);
  assert.equal(r.status, 0, r.err);
  const sent = s.calls().at(-1).body;
  assert.equal(sent.title, "-x");
  assert.equal(sent.body, "- [ ] item");
  const dashes = s.run(s.repo, [
    "pr",
    "create",
    "--head",
    "h",
    "--base",
    "main",
    "--title",
    "T",
    "--body",
    "--",
  ]);
  assert.equal(dashes.status, 0, dashes.err);
  assert.equal(s.calls().at(-1).body.body, "--");
});

test("a string option with no value at the end exits with 2", () => {
  const s = sandbox();
  assert.equal(s.run(s.repo, ["pr", "find", "x", "--title"]).status, 2);
  assert.equal(s.run(s.repo, ["pr", "find", "x", "-R"]).status, 2);
});

const PULLS = "repos/acme/widgets/pulls?state=all";

const prPage = (page, size) =>
  Array.from({ length: size }, (_, i) =>
    pull(page * 1000 + i, "MERGED", "feat/1-x"),
  );

const listAllPrs = async (s) => {
  const { listPrs } = await import("../dist/index.js");

  return s.lib(() =>
    listPrs("acme/widgets", { state: "all", limit: Infinity }),
  );
};

test("listPrs: reads page by page until a short one", async () => {
  const s = sandbox();
  s.page(PULLS, prPage(1, 100), 1);
  s.page(PULLS, prPage(2, 1), 2);

  const { prs, truncated } = await listAllPrs(s);

  assert.equal(prs.length, 101);
  assert.equal(truncated, false);
  assert.equal(prs[0].state, "MERGED");
  assert.deepEqual(
    s.calls().map((call) => call.path),
    [`${PULLS}&per_page=100&page=1`, `${PULLS}&per_page=100&page=2`],
  );
});

test("listPrs: open by default and stops at the limit, 100 unless given", async () => {
  const s = sandbox();
  s.page("repos/acme/widgets/pulls?state=open", prPage(1, 100));
  const { listPrs } = await import("../dist/index.js");

  const byDefault = await s.lib(() => listPrs("acme/widgets"));
  assert.equal(byDefault.prs.length, 100);
  assert.equal(byDefault.truncated, false);
  assert.equal(s.calls().length, 1);

  const two = await s.lib(() => listPrs("acme/widgets", { limit: 2 }));
  assert.deepEqual(
    two.prs.map((pr) => pr.number),
    [1000, 1001],
  );
  assert.equal(two.truncated, false);
});

test("listPrs: ten full pages are the ceiling and mark the list as cut", async () => {
  const s = sandbox();
  for (let page = 1; page <= 10; page += 1)
    s.page(PULLS, prPage(page, 100), page);

  const { prs, truncated } = await listAllPrs(s);

  assert.equal(prs.length, 1000);
  assert.equal(truncated, true);
  assert.equal(s.calls().length, 10);
});

test("listPrs: a failed first page throws, a later one cuts the list", async () => {
  const s = sandbox();
  const { GitHubError } = await import("../dist/index.js");
  await assert.rejects(
    listAllPrs(s),
    (error) =>
      error instanceof GitHubError &&
      error.status === 404 &&
      /could not list the PRs of acme\/widgets/.test(error.message),
  );

  s.page(PULLS, prPage(1, 100), 1);
  const { prs, truncated } = await listAllPrs(s);
  assert.equal(prs.length, 100);
  assert.equal(truncated, true);
});
