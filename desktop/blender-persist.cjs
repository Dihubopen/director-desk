const fs = require('node:fs/promises');
const path = require('node:path');

/** Copy the converted package beside the .blend without overwriting an earlier run. */
async function persistConverted({ inputPath, output }) {
    const base = path.join(path.dirname(inputPath), `${path.basename(inputPath, path.extname(inputPath))}.converted`);
    let target = base;
    for (let index = 2; ; index += 1) {
        try { await fs.access(target); target = `${base}-${String(index)}`; } catch { break; }
    }
    await fs.cp(output, target, { recursive: true, force: false, errorOnExist: true });
    return target;
}

module.exports = { persistConverted };
