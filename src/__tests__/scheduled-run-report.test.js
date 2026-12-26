import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { load } from 'js-yaml';

import {
    describeRun,
    findEarlierPass,
    judgeRun,
    reportRun,
    updateIssue,
} from '../../scripts/report-scheduled-run.mjs';

// What the weekly run of the live tests says about itself (issue #1103). A wrong "the tests failed"
// for an expired API key teaches everybody to ignore it, and a wrong "passed" hides what it is for.

const WORKFLOWS = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../.github/workflows'
);
const workflow = (file) => load(readFileSync(path.join(WORKFLOWS, file), 'utf8'));

const names = { checkSteps: ['Check it'], testSteps: ['Test A', 'Test B'] };

/**
 * A job as GitHub's API gives it.
 *
 * @param {string} name - The job's name.
 * @param {string|null} conclusion - How it ended. Null while it runs.
 * @param {object} steps - Conclusion by name of step.
 *
 * @returns {object} The job.
 */
const job = (name, conclusion, steps = {}) => ({
    name,
    conclusion,
    html_url: `https://example.com/${name}`,
    steps: Object.entries(steps).map(([step, how]) => ({ name: step, conclusion: how })),
});

const good = [
    job('one', 'success', { 'Set up job': 'success', 'Check it': 'success', 'Test A': 'success' }),
    job('two', 'success', { 'Test B': 'success' }),
];

describe('judgeRun', () => {
    test('passed: every test step ran and passed', () => {
        expect(judgeRun(good, names)).toEqual({
            verdict: 'passed',
            failures: [],
            notRun: [],
            checked: true,
        });
    });

    test('a green run that skipped a test is no pass', () => {
        const judged = judgeRun([good[0], job('two', 'skipped')], names);
        expect(judged).toMatchObject({ verdict: 'other', failures: [], notRun: ['Test B'] });
    });

    test('a test step that was skipped within a green job is no pass', () => {
        const judged = judgeRun([good[0], job('two', 'success', { 'Test B': 'skipped' })], names);
        expect(judged).toMatchObject({ verdict: 'other', notRun: ['Test B'] });
    });

    test('environment: the check failed, and nothing after it ran', () => {
        const judged = judgeRun(
            [
                job('one', 'failure', { 'Check it': 'failure', 'Test A': 'skipped' }),
                job('two', 'skipped'),
            ],
            names
        );
        expect(judged).toMatchObject({
            verdict: 'environment',
            failures: [{ job: 'one', step: 'Check it' }],
            checked: false,
        });
    });

    test('tests: a test failed after the check had passed', () => {
        const judged = judgeRun(
            [
                job('one', 'failure', { 'Check it': 'success', 'Test A': 'failure' }),
                job('two', 'skipped'),
            ],
            names
        );
        expect(judged).toMatchObject({
            verdict: 'tests',
            failures: [{ job: 'one', step: 'Test A' }],
            checked: true,
        });
    });

    test('tests: a test that took too long is cancelled, and its job with it', () => {
        const judged = judgeRun(
            [job('one', 'cancelled', { 'Check it': 'success', 'Test A': 'cancelled' })],
            names
        );
        expect(judged.verdict).toBe('tests');
    });

    test('tests win over other failures in the same run', () => {
        const judged = judgeRun(
            [
                job('lint', 'failure', { Lint: 'failure' }),
                good[0],
                job('two', 'failure', { 'Test B': 'failure' }),
            ],
            names
        );
        expect(judged.verdict).toBe('tests');
        expect(judged.failures).toHaveLength(2);
    });

    test('other: a step that is neither the check nor a test', () => {
        const judged = judgeRun([job('one', 'failure', { 'Pin npm': 'failure' })], names);
        expect(judged).toMatchObject({ verdict: 'other', failures: [{ step: 'Pin npm' }] });
    });

    test('other: a job that no runner picked up', () => {
        const judged = judgeRun([job('one', 'failure')], names);
        expect(judged).toMatchObject({ verdict: 'other', failures: [{ step: null }] });
    });

    test('other: a run without any job, and one that has not ended', () => {
        expect(judgeRun([], names).verdict).toBe('other');
        expect(judgeRun([good[0], job('two', null)], names).verdict).toBe('other');
    });

    test('the job that reports on its own run does not count', () => {
        const reporting = job('report', null, { Report: null });
        expect(judgeRun([...good, reporting], names).verdict).toBe('passed');
    });
});

const report = (verdict, more = {}) => ({
    verdict,
    failures: [],
    notRun: [],
    checked: true,
    tested: 'Qlik Sense Cloud',
    runUrl: 'https://example.com/run',
    commit: '0123456789abcdef',
    commitUrl: 'https://example.com/commit',
    passedBefore: '',
    ...more,
});

describe('describeRun', () => {
    const failed = { failures: [{ job: 'one', step: 'Test A', url: 'https://example.com/one' }] };

    test('says where it failed, and which commit was tested', () => {
        const text = describeRun(report('tests', failed));
        expect(text).toContain('| [one](https://example.com/one) | Test A |');
        expect(text).toContain('Commit: [0123456](https://example.com/commit)');
    });

    test('rules out a change in Butler Sheet Icons only if the commit has passed before', () => {
        const before = { ...failed, passedBefore: 'https://example.com/earlier' };
        expect(describeRun(report('tests', before))).toContain(
            '[has passed before](https://example.com/earlier). So the cause is not a change in Butler Sheet Icons.'
        );
        expect(describeRun(report('tests', failed))).toContain(
            'a change in Butler Sheet Icons can be the cause too'
        );
    });

    test('does not claim that the environment was fine when that was not checked', () => {
        expect(describeRun(report('tests', failed))).toContain('environment passed at the start');
        expect(describeRun(report('tests', { ...failed, checked: false }))).toContain(
            'did not pass or did not run'
        );
    });

    test('names the tests that did not run, when nothing failed', () => {
        expect(describeRun(report('other', { notRun: ['Test A', 'Test B'] }))).toContain(
            'these steps have not run: Test A, Test B.'
        );
    });
});

/**
 * Stands in for GitHub.
 *
 * @param {Array<object>} issues - The open issues.
 *
 * @returns {jest.Mock} The function that calls it.
 */
const githubWith = (issues) =>
    jest.fn(async (address, { method = 'GET' } = {}) => {
        if (method === 'POST' && address === 'issues') return { html_url: 'https://example.com/9' };
        if (method !== 'GET') return {};
        const page = Number(/page=(\d+)$/.exec(address)[1]);
        return issues.slice((page - 1) * 100, page * 100);
    });

const writes = (api) =>
    api.mock.calls
        .filter(([, options]) => options?.method)
        .map(([address, { method, body }]) => ({ call: `${method} ${address}`, body }));

describe('updateIssue', () => {
    const mine = {
        number: 7,
        html_url: 'https://example.com/7',
        body: '<!-- scheduled-run-report: Qlik Sense Cloud -->\nwhatever',
    };
    const others = [
        { number: 1, body: null },
        { number: 2, body: '<!-- scheduled-run-report: Qlik Sense -->' },
        { number: 3, body: mine.body, pull_request: {} },
    ];

    test('opens an issue the first time, for the one who is to know', async () => {
        const api = githubWith(others);
        await expect(updateIssue(report('environment'), 'someone', api)).resolves.toBe(
            'Opened https://example.com/9'
        );
        expect(writes(api)).toEqual([
            {
                call: 'POST issues',
                body: {
                    title: 'The weekly tests against Qlik Sense Cloud do not pass',
                    body: expect.stringContaining(
                        '<!-- scheduled-run-report: Qlik Sense Cloud -->'
                    ),
                    assignees: ['someone'],
                },
            },
        ]);
    });

    test('comments on it the next times, and opens no other', async () => {
        const api = githubWith([...others, mine]);
        await updateIssue(report('tests'), 'someone', api);
        expect(writes(api).map(({ call }) => call)).toEqual(['POST issues/7/comments']);
    });

    test('finds it behind a hundred others', async () => {
        const many = Array.from({ length: 100 }, (_, number) => ({ number, body: 'other' }));
        const api = githubWith([...many, mine]);
        await updateIssue(report('tests'), 'someone', api);
        expect(writes(api).map(({ call }) => call)).toEqual(['POST issues/7/comments']);
    });

    test('closes it when the run passes', async () => {
        const api = githubWith([mine]);
        await updateIssue(report('passed'), 'someone', api);
        expect(writes(api)).toEqual([
            { call: 'POST issues/7/comments', body: { body: expect.stringContaining('Passed') } },
            {
                call: 'PATCH issues/7',
                body: { state: 'closed', state_reason: 'completed' },
            },
        ]);
    });

    test('writes nothing when all is well and was before', async () => {
        const api = githubWith(others);
        await updateIssue(report('passed'), 'someone', api);
        expect(writes(api)).toEqual([]);
    });
});

describe('findEarlierPass and reportRun', () => {
    const run = { id: 30, workflow_id: 5, head_sha: 'abc', html_url: 'https://example.com/30' };
    const failing = [job('one', 'failure', { 'Check it': 'success', 'Test A': 'failure' })];

    /**
     * Stands in for GitHub, with runs of one workflow on one commit.
     *
     * @param {object} jobsOf - Jobs by id of run.
     *
     * @returns {jest.Mock} The function that calls it.
     */
    const runsApi = (jobsOf) =>
        jest.fn(async (address) => {
            const jobs = /^actions\/runs\/(\d+)\/jobs/.exec(address);
            if (jobs) return { jobs: jobsOf[jobs[1]] };
            if (address === 'actions/runs/30') return run;
            if (address.startsWith('actions/workflows/5/runs?head_sha=abc&status=success')) {
                return {
                    workflow_runs: Object.keys(jobsOf).map((id) => ({
                        id: Number(id),
                        html_url: `https://example.com/${id}`,
                    })),
                };
            }
            throw new Error(`Not expected: ${address}`);
        });

    const env = {
        GITHUB_REPOSITORY: 'someone/somewhere',
        RUN_ID: '30',
        TESTED: 'Qlik Sense Cloud',
        CHECK_STEPS: 'Check it\n',
        TEST_STEPS: 'Test A\n  Test B\n',
        DRY_RUN: 'true',
    };

    test('a green run that tested nothing is no earlier pass, and neither is a later one', async () => {
        const rehearsal = [job('sign', 'success', { Sign: 'success' })];
        const without = runsApi({ 31: good, 30: good, 20: rehearsal });
        await expect(findEarlierPass(run, names, without)).resolves.toBe('');
        const withOne = runsApi({ 31: good, 20: rehearsal, 10: good });
        await expect(findEarlierPass(run, names, withOne)).resolves.toBe('https://example.com/10');
    });

    test('looks for an earlier pass when the tests failed', async () => {
        const { report: made } = await reportRun(env, runsApi({ 30: failing, 10: good }));
        expect(made).toMatchObject({
            verdict: 'tests',
            passedBefore: 'https://example.com/10',
            commit: 'abc',
            commitUrl: 'https://github.com/someone/somewhere/commit/abc',
        });
    });

    test('takes the word of the workflow for it when there is one, also for "no"', async () => {
        const api = runsApi({ 30: failing, 10: good });
        const { report: made } = await reportRun({ ...env, PASSED_BEFORE: '', COMMIT: 'def' }, api);
        expect(made).toMatchObject({
            passedBefore: '',
            commit: 'def',
            commitUrl: 'https://github.com/ptarmiganlabs/butler-sheet-icons/commit/def',
        });
        expect(api).toHaveBeenCalledTimes(2);
    });

    test('a dry run writes nothing', async () => {
        const { done } = await reportRun(env, runsApi({ 30: failing }));
        expect(done).toContain('dry run');
    });

    test('refuses to call a run passed when it was told of no test', async () => {
        await expect(reportRun({ ...env, TEST_STEPS: '\n' }, runsApi({}))).rejects.toThrow(
            'TEST_STEPS'
        );
    });
});

describe('the weekly workflow and ci.yaml', () => {
    const weekly = workflow('weekly-qscloud-tests.yaml').jobs['weekly-qscloud-tests'];
    const ci = workflow('ci.yaml');
    const { env } = weekly.steps.find((step) => step.name === 'Report');
    const listed = (value) => value.trim().split('\n');
    const jobsWith = (name) =>
        Object.entries(ci.jobs)
            .filter(([, { steps }]) => steps?.some((step) => step.name === name))
            .map(([id]) => id);

    test('the report goes by names of steps that exist', () => {
        for (const name of [...listed(env.CHECK_STEPS), ...listed(env.TEST_STEPS)]) {
            expect({ name, jobs: jobsWith(name) }).toEqual({
                name,
                jobs: expect.arrayContaining([expect.any(String)]),
            });
        }
    });

    test('and by those of every job that holds the credentials of the tenant', () => {
        const holding = Object.entries(ci.jobs)
            .filter(([, { environment }]) => environment === 'qscloud-tests')
            .map(([id]) => id);
        expect(holding.length).toBeGreaterThan(0);
        expect([...new Set(listed(env.TEST_STEPS).flatMap(jobsWith))].sort()).toEqual(
            holding.sort()
        );
    });

    test('the environment is checked before the first test against the tenant', () => {
        const [checking] = jobsWith(listed(env.CHECK_STEPS)[0]);
        const order = ci.jobs[checking].steps.map((step) => step.name);
        expect(order.indexOf('Check Qlik Sense Cloud')).toBeLessThan(
            order.indexOf('Run QS cloud tests')
        );
    });

    test('a run of the tests alone never gets to release-please', () => {
        expect(ci.on.workflow_dispatch.inputs.tests_only).toMatchObject({
            type: 'boolean',
            default: false,
        });
        expect(ci.jobs['release-please'].if).toContain('&& !inputs.tests_only');
        const start = weekly.steps.find((step) => step.id === 'start');
        expect(start.run).toContain("-f 'inputs[tests_only]=true'");
    });

    test('the job that writes the issue has no secret', () => {
        expect(weekly.environment).toBeUndefined();
        expect(JSON.stringify(workflow('weekly-qscloud-tests.yaml'))).not.toContain('secrets.');
    });
});
