#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const {
    loadCrReviewSkillConfig
} = require('./lib/runtime-config');
const {
    failCrReviewTask,
    finalizeCrReviewTask,
    parseReviewRequestFromText,
    prepareCrReviewTask,
    startCrReviewTask,
    validateReviewRequest
} = require('./lib');
const {
    readJson
} = require('./lib/utils/fs-json');

function printUsage() {
    console.log(`用法：
  node skills/cr-review/scripts/cli.js prepare <request.json>
  node skills/cr-review/scripts/cli.js start-review <requestId|context.json> [message]
  node skills/cr-review/scripts/cli.js finalize <requestId|context.json> <review-result.json>
  node skills/cr-review/scripts/cli.js fail <requestId|context.json> <error.json|错误文本>
  node skills/cr-review/scripts/cli.js validate <request.json>
  node skills/cr-review/scripts/cli.js parse-message <payload.json>
  node skills/cr-review/scripts/cli.js status <任务ID|latest>`);
}

function readInputJson(filePath) {
    const absolutePath = path.resolve(filePath);
    return JSON.parse(fs.readFileSync(absolutePath, 'utf8'));
}

function readJsonOrText(arg) {
    const absolutePath = path.resolve(arg);

    if (fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile()) {
        return readInputJson(absolutePath);
    }

    return {
        message: String(arg || '').trim() || '任务失败。'
    };
}

async function resolveStatusFile(config, selector) {
    const jobsDir = path.join(
        config.reviewRuntime.dataDir,
        config.reviewRuntime.executionRecordDirName || 'jobs'
    );

    if (!fs.existsSync(jobsDir)) {
        return '';
    }

    if (selector !== 'latest') {
        return path.join(jobsDir, selector, 'state.json');
    }

    const names = fs.readdirSync(jobsDir).filter(Boolean);
    let latestName = '';
    let latestTime = 0;

    names.forEach((name) => {
        const filePath = path.join(jobsDir, name, 'state.json');

        if (!fs.existsSync(filePath)) {
            return;
        }

        const stat = fs.statSync(filePath);

        if (stat.mtimeMs > latestTime) {
            latestTime = stat.mtimeMs;
            latestName = name;
        }
    });

    return latestName ? path.join(jobsDir, latestName, 'state.json') : '';
}

async function main() {
    const [command = '', arg1 = '', arg2 = '', ...rest] = process.argv.slice(2);

    if (!command || command === '--help' || command === '-h') {
        printUsage();
        return;
    }

    const config = loadCrReviewSkillConfig({
        rootDir: process.cwd()
    });

    if (command === 'validate') {
        const payload = readInputJson(arg1);
        const result = validateReviewRequest(payload);
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
    }

    if (command === 'parse-message') {
        const payload = readInputJson(arg1);
        const result = parseReviewRequestFromText(payload, {
            commandTriggers: payload.commandTriggers || ['/cr', 'cr', '/audit', 'audit']
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.errors && result.errors.length ? 1 : 0);
    }

    if (command === 'prepare') {
        const payload = readInputJson(arg1);
        const result = await prepareCrReviewTask(config, payload);
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
    }

    if (command === 'start-review') {
        const message = [arg2, ...rest].filter(Boolean).join(' ').trim();
        const result = await startCrReviewTask(config, arg1, message || undefined);
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
    }

    if (command === 'finalize') {
        const reviewResult = readInputJson(arg2);
        const result = await finalizeCrReviewTask(config, arg1, reviewResult);
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
    }

    if (command === 'fail') {
        const failurePayload = readJsonOrText(arg2);
        const result = await failCrReviewTask(config, arg1, failurePayload);
        console.log(JSON.stringify(result, null, 2));
        process.exit(0);
    }

    if (command === 'status') {
        const statusPath = await resolveStatusFile(config, arg1 || 'latest');

        if (!statusPath || !fs.existsSync(statusPath)) {
            console.error('未找到对应的 skill 执行状态。');
            process.exit(1);
        }

        const state = await readJson(statusPath, {});
        console.log(JSON.stringify(state, null, 2));
        return;
    }

    printUsage();
    process.exit(1);
}

main().catch((error) => {
    console.error(error && error.stack ? error.stack : error.message);
    process.exit(1);
});
