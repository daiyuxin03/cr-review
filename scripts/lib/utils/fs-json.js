const fs = require('fs');
const path = require('path');

async function ensureDir(dirPath) {
    await fs.promises.mkdir(dirPath, { recursive: true });
    return dirPath;
}

async function readJson(filePath, defaultValue) {
    try {
        const content = await fs.promises.readFile(filePath, 'utf8');
        return JSON.parse(content);
    } catch (error) {
        if (error.code === 'ENOENT') {
            return defaultValue;
        }

        throw error;
    }
}

async function writeJson(filePath, data) {
    const dirPath = path.dirname(filePath);
    const tempPath = `${filePath}.tmp`;
    await ensureDir(dirPath);
    await fs.promises.writeFile(tempPath, JSON.stringify(data, null, 2), 'utf8');
    await fs.promises.rename(tempPath, filePath);
}

function toSafePathSegment(value) {
    return String(value || '')
        .trim()
        .replace(/[^a-zA-Z0-9._-]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'default';
}

module.exports = {
    ensureDir,
    readJson,
    toSafePathSegment,
    writeJson
};
