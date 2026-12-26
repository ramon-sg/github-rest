/**
 * @file Library entry point: what an issue workflow uses from GitHub, over REST only.
 */
export { GitHubError } from "./gh.js";
export {
  addComment,
  assign,
  type Comment,
  createIssue,
  editIssue,
  type IssueChange,
  type IssueFilter,
  issueComments,
  type IssueView,
  listIssues,
  type NewIssue,
  viewIssue,
} from "./issues.js";
export {
  createLabel,
  type Label,
  listLabels,
  type NewLabel,
} from "./labels.js";
export type { Local } from "./local.js";
export { closesIssue, issueBranchRe, prIssues, refsIssue } from "./match.js";
export {
  createPr,
  findPr,
  getPr,
  listPrs,
  type NewPr,
  type Pr,
  type PrChange,
  type PrCommit,
  prCommits,
  type PrFilter,
  type PrState,
  updatePr,
} from "./pulls.js";
export {
  type Check,
  type CheckBucket,
  prChecks,
  prComments,
  prReviews,
  replyToComment,
  type Review,
  type Thread,
} from "./reviews.js";
export {
  addProjectItem,
  type FieldChange,
  type FieldValue,
  fieldByName,
  inClaudeCloud,
  InvalidFieldValueError,
  type IssueRef,
  type OwnerKind,
  type ProjectField,
  type ProjectItem,
  type ProjectRef,
  projectFields,
  projectItems,
  projectPath,
  PROJECTS_GUIDE,
  ProjectsBlockedError,
  setProjectField,
} from "./projects.js";
export { InvalidRepoEnvError, resolveRepo } from "./repo.js";
export { type StartResult, startBranch } from "./start.js";
export {
  type IssueEntry,
  type IssueWork,
  readWork,
  type WorkBranch,
  type WorkOutput,
  type WorkPr,
} from "./work.js";
