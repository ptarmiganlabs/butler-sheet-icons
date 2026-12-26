#!/usr/bin/env node
// Platform: Cross-platform (macOS, Linux, Windows)
// Requires: Node.js. No npm packages: jobs that have not run `npm ci` use it.

/**
 * Says what a scheduled run of the live tests found, and keeps one issue about it (issue #1103).
 *
 * The tests run on a schedule to find out that Qlik Sense has changed. A red run says so only if it
 * does not also mean "the API key has expired" or "the runner was off". So the verdict is one of:
 *
 *   passed        every test step ran, and passed. A green run that skipped them is no pass.
 *   environment   the check of the test environment failed, so no test ran
 *   tests         the tests themselves failed, in an environment that was fine
 *   other         anything else: no runner, no packages, a test that has nothing to do with Qlik
 *
 * And if the same commit has passed before, the change is not in Butler Sheet Icons.
 *
 * There is one issue at a time: opened by the first run that does not pass, commented on by the next
 * ones, closed by the first that does. Nothing from the logs goes into it, only names of jobs and
 * steps, because the issue may be public.
 *
 * Exits with 1 unless the verdict is "passed", so that the run that reports is red too.
 *
 * Environment variables:
 *   GITHUB_TOKEN       reads runs. Writes issues, unless DRY_RUN is set
 *   GITHUB_REPOSITORY  where the run is, and where the issue goes
 *   RUN_ID             the run to report on
 *   TESTED             what the tests run against, such as "Qlik Sense Cloud"
 *   CHECK_STEPS        names of the steps that check the test environment, one per line
 *   TEST_STEPS         names of the steps that run the tests, one per line
 *   COMMIT             optional: the commit of butler-sheet-icons that was tested, when the run is in
 *                      another repository and so has a commit of its own
 *   PASSED_BEFORE      optional: address of an earlier run in which that commit passed, or empty.
 *                      Without the variable, it is looked up among the runs of the same workflow
 *   ASSIGNEE           optional: whose issue it is. GitHub tells them about every comment
 *   DRY_RUN            optional: "true" to write the report only to the log and the run's summary
 */

import { appendFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/**
 * Marks the issue as this script's. Titles can be edited, and are.
 *
 * @param {string} tested - What the tests run against.
 *
 * @returns {string} A comment that GitHub does not show.
 */
const marker = (tested) => `<!-- scheduled-run-report: ${tested} -->`;

const FINE = new Set(['success', 'skipped', 'neutral']);

/**
 * Judges a run by its jobs.
 *
 * @param {Array<object>} jobs - Its jobs, with their steps. Jobs that have not ended are left out:
 *     the one that reports on its own run is among them.
 * @param {{checkSteps: string[], testSteps: string[]}} names - Names of the steps that check the
 *     environment, and of those that run the tests.
 *
 * @returns {{verdict: string, failures: Array<{job: string, step: string|null, url: string}>,
 *     notRun: string[], checked: boolean}} The verdict, where it failed, the test steps that did not
 *     pass, and whether the check of the environment did.
 */
export const judgeRun = (jobs, { checkSteps, testSteps }) => {
    const failures = jobs
        .filter((job) => job.conclusion && !FINE.has(job.conclusion))
        .map((job) => {
            // A job that takes too long is cancelled, and so is the step it was at.
            const step = job.steps?.find(
                ({ conclusion }) => conclusion && !FINE.has(conclusion)
            )?.name;
            return { job: job.name, step: step ?? null, url: job.html_url };
        });
    const passedSteps = new Set(
        jobs.flatMap((job) =>
            (job.steps ?? []).filter((s) => s.conclusion === 'success').map((s) => s.name)
        )
    );
    const notRun = testSteps.filter((name) => !passedSteps.has(name));
    const failedAt = (names) => failures.some(({ step }) => names.includes(step));

    let verdict = 'other';
    if (failedAt(testSteps)) verdict = 'tests';
    else if (failedAt(checkSteps)) verdict = 'environment';
    else if (failures.length === 0 && notRun.length === 0) verdict = 'passed';

    return {
        verdict,
        failures,
        notRun,
        checked: checkSteps.length > 0 && checkSteps.every((name) => passedSteps.has(name)),
    };
};

/** What each verdict comes down to. */
const HEADLINES = {
    passed: (tested) => `**Passed.** The tests against ${tested} ran, and all of them passed.`,
    environment: (tested) =>
        `**The test environment is broken.** The check before the tests against ${tested} failed, so none of them ran. This says nothing about Butler Sheet Icons.`,
    tests: (tested) => `**The tests against ${tested} failed.**`,
    other: (tested) =>
        `**The run failed outside the tests against ${tested}.** It may not have come as far as testing them.`,
};

/**
 * Describes a run in markdown.
 *
 * @param {object} report - What `judgeRun` returned, with `tested`, `runUrl`, `commit`, `commitUrl`
 *     and `passedBefore`.
 *
 * @returns {string} The text of the issue, or of a comment on it.
 */
export const describeRun = (report) => {
    const { verdict, failures, notRun, checked, tested } = report;
    const { runUrl, commit, commitUrl, passedBefore } = report;
    const lines = [HEADLINES[verdict](tested), ''];

    if (failures.length > 0) {
        lines.push('| Job | Failed at |', '| --- | --- |');
        for (const { job, step, url } of failures) {
            lines.push(
                `| [${job}](${url}) | ${step ?? 'No step is known. It may not have got a runner.'} |`
            );
        }
        lines.push('');
    } else if (verdict === 'other') {
        lines.push(`No job has failed, but these steps have not run: ${notRun.join(', ')}.`, '');
    }

    if (verdict === 'tests') {
        lines.push(
            checked
                ? 'The check of the test environment passed at the start of the run.'
                : 'The check of the test environment did not pass or did not run, so look there first.',
            '',
            passedBefore
                ? `The same commit [has passed before](${passedBefore}). So the cause is not a change in Butler Sheet Icons. Something around it has changed: ${tested}, the browser, or the account the tests sign in with, which is not checked beforehand.`
                : 'The same commit has not passed before, so a change in Butler Sheet Icons can be the cause too.',
            ''
        );
    }

    lines.push(`Run: ${runUrl}`, `Commit: [${commit.slice(0, 7)}](${commitUrl})`);
    return lines.join('\n');
};

/**
 * Opens, updates or closes the issue.
 *
 * @param {object} report - As for `describeRun`, with `verdict`.
 * @param {string} assignee - Whose issue it is. Empty for nobody.
 * @param {Function} api - Calls GitHub: `api(path, {method, body})`, with a path in the repository.
 *
 * @returns {Promise<string>} What was done, for the log.
 */
export const updateIssue = async (report, assignee, api) => {
    const mark = marker(report.tested);
    const mine = [];
    for (let page = 1; ; page += 1) {
        const issues = await api(`issues?state=open&per_page=100&page=${page}`);
        mine.push(...issues.filter((issue) => !issue.pull_request && issue.body?.includes(mark)));
        if (issues.length < 100) break;
    }
    const text = describeRun(report);

    if (report.verdict !== 'passed' && mine.length === 0) {
        const issue = await api('issues', {
            method: 'POST',
            body: {
                title: `The weekly tests against ${report.tested} do not pass`,
                body: `${mark}\n${text}\n\nThe weekly run opened this issue. It comments here as long as it does not pass, and closes the issue when it does.`,
                assignees: assignee ? [assignee] : [],
            },
        });
        return `Opened ${issue.html_url}`;
    }

    for (const { number } of mine) {
        await api(`issues/${number}/comments`, { method: 'POST', body: { body: text } });
        if (report.verdict === 'passed') {
            await api(`issues/${number}`, {
                method: 'PATCH',
                body: { state: 'closed', state_reason: 'completed' },
            });
        }
    }

    if (mine.length === 0) return 'No issue is open, and none is needed.';
    const what = report.verdict === 'passed' ? 'Closed' : 'Commented on';
    return `${what} ${mine.map((issue) => issue.html_url).join(', ')}`;
};

/**
 * Looks for an earlier run of the same workflow in which the same commit passed.
 *
 * Not every green run will do: a rehearsal of the signing is one of the same workflow, on the same
 * commit, and tests nothing. So each is judged like the run itself.
 *
 * @param {object} run - The run to look before.
 * @param {object} names - Names of the steps, as for `judgeRun`.
 * @param {Function} api - Calls GitHub, as for `updateIssue`.
 *
 * @returns {Promise<string>} Address of the run. Empty when there is none.
 */
export const findEarlierPass = async (run, names, api) => {
    const { workflow_runs: runs } = await api(
        `actions/workflows/${run.workflow_id}/runs?head_sha=${run.head_sha}&status=success&per_page=30`
    );

    for (const earlier of runs) {
        if (earlier.id >= run.id) continue;
        const { jobs } = await api(`actions/runs/${earlier.id}/jobs?per_page=100`);
        if (judgeRun(jobs, names).verdict === 'passed') return earlier.html_url;
    }

    return '';
};

/**
 * Makes the function that calls GitHub.
 *
 * @param {object} env - The environment variables.
 *
 * @returns {Function} `api(path, {method, body})`, which resolves to the parsed answer and throws
 *     on anything but success.
 */
const githubApi = (env) => {
    const base = `${env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${env.GITHUB_REPOSITORY}`;

    return async (path, { method = 'GET', body } = {}) => {
        const response = await fetch(`${base}/${path}`, {
            method,
            headers: {
                Accept: 'application/vnd.github+json',
                Authorization: `Bearer ${env.GITHUB_TOKEN}`,
                'X-GitHub-Api-Version': '2022-11-28',
            },
            body: body && JSON.stringify(body),
            signal: AbortSignal.timeout(30000),
        });
        if (!response.ok) {
            throw new Error(`GitHub answered ${response.status} to ${method} ${path}`);
        }
        return response.json();
    };
};

/**
 * Reports on a run.
 *
 * @param {object} env - The environment variables listed at the top.
 * @param {Function} api - Calls GitHub, as for `updateIssue`.
 *
 * @returns {Promise<{report: object, text: string, done: string}>} The report, the same in markdown,
 *     and what became of the issue.
 */
export const reportRun = async (env, api) => {
    const lines = (value) =>
        (value ?? '')
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean);
    const names = { checkSteps: lines(env.CHECK_STEPS), testSteps: lines(env.TEST_STEPS) };
    if (names.testSteps.length === 0) throw new Error('TEST_STEPS names no step');

    const run = await api(`actions/runs/${env.RUN_ID}`);
    const { jobs } = await api(`actions/runs/${env.RUN_ID}/jobs?per_page=100`);
    const judged = judgeRun(jobs, names);
    const report = {
        ...judged,
        tested: env.TESTED,
        runUrl: run.html_url,
        commit: env.COMMIT || run.head_sha,
        commitUrl: env.COMMIT
            ? `https://github.com/ptarmiganlabs/butler-sheet-icons/commit/${env.COMMIT}`
            : `https://github.com/${env.GITHUB_REPOSITORY}/commit/${run.head_sha}`,
        passedBefore: '',
    };
    if (report.verdict === 'tests') {
        report.passedBefore = env.PASSED_BEFORE ?? (await findEarlierPass(run, names, api));
    }

    const done =
        env.DRY_RUN === 'true'
            ? 'No issue is touched in a dry run.'
            : await updateIssue(report, env.ASSIGNEE ?? '', api);
    return { report, text: describeRun(report), done };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { report, text, done } = await reportRun(process.env, githubApi(process.env));

    console.log(`${text}\n\n${done}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n${done}\n`);
    }
    if (report.verdict !== 'passed') process.exitCode = 1;
}
