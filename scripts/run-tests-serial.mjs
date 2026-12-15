import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { acquireTestRunLock } from './testRunLock.mjs';

const runLock = await acquireTestRunLock();

let child;
let exitCode = 1;
try {
  async function findTestFiles(directory, relativeDirectory = '') {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (['.git', 'dist', 'node_modules'].includes(entry.name)) continue;
        files.push(...await findTestFiles(path.join(directory, entry.name), path.join(relativeDirectory, entry.name)));
      } else if (entry.isFile() && /\.(?:test|spec)\.(?:[cm]?js|tsx?)$/i.test(entry.name)) {
        files.push(path.join(relativeDirectory, entry.name));
      }
    }
    return files;
  }

  const requestedFiles = process.argv.slice(2);
  const testFiles = requestedFiles.length ? requestedFiles : (await findTestFiles(process.cwd())).sort();
  if (!testFiles.length) throw new Error('No test files were found.');

  child = spawn(process.execPath, [
    '--import', './scripts/tsx-os-preload.mjs',
    '--import', 'tsx',
    '--import', './backend/testRuntime.ts',
    '--test',
    '--test-concurrency=1',
    ...testFiles,
  ], {
    stdio: 'inherit',
    env: {
      ...process.env,
      APP_ENV: 'test',
      PUZZLES_TEST_RUN_LOCK_TOKEN: runLock.token,
    },
  });

  const result = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  exitCode = result.code ?? (result.signal ? 1 : 0);
} finally {
  await runLock.release();
}

process.exitCode = exitCode;
