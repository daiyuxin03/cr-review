const { spawn } = require('child_process');

function runCommand(command, args = [], options = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: options.cwd,
            env: options.env || process.env,
            shell: false,
            stdio: ['ignore', 'pipe', 'pipe']
        });

        const stdoutChunks = [];
        const stderrChunks = [];

        child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
        child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
        child.on('error', reject);
        child.on('close', (code) => {
            const stdout = Buffer.concat(stdoutChunks).toString('utf8');
            const stderr = Buffer.concat(stderrChunks).toString('utf8');

            if (code === 0) {
                resolve({ code, stdout, stderr });
                return;
            }

            const detail = (stderr || stdout).trim();
            const message = detail
                ? `命令执行失败：${command} ${args.join(' ')}\n${detail}`
                : `命令执行失败：${command} ${args.join(' ')}`;
            const error = new Error(message);
            error.code = code;
            error.stdout = stdout;
            error.stderr = stderr;
            reject(error);
        });
    });
}

module.exports = {
    runCommand
};
