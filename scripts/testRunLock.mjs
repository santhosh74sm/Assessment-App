import { randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { link, open, readFile, rename, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function acquireTestRunLock({ inheritedToken, lockPath = path.join(os.tmpdir(), 'puzzles-assessment-mongo-test.lock') } = {}) {
  const token = inheritedToken || `${process.pid}:${randomUUID()}`;
  if (inheritedToken) {
    if (await readFile(lockPath, 'utf8').catch(() => '') !== inheritedToken) {
      throw new Error('Test-run lock token does not match the active lock.');
    }
    return { token, release: async () => {}, releaseSync: () => {} };
  }

  while (true) {
    const candidatePath = `${lockPath}.${token.replace(':', '.')}.pending`;
    const candidate = await open(candidatePath, 'wx');
    try {
      await candidate.writeFile(token, 'utf8');
      await candidate.close();
      await link(candidatePath, lockPath);
      await unlink(candidatePath).catch(() => {});
      break;
    } catch (error) {
      await candidate.close().catch(() => {});
      await unlink(candidatePath).catch(() => {});
      if (error?.code !== 'EEXIST') throw error;

      let owner = '';
      try {
        owner = await readFile(lockPath, 'utf8');
      } catch (readError) {
        if (readError?.code !== 'ENOENT') throw readError;
        continue;
      }

      const ownerPid = Number(owner.split(':', 1)[0]);
      let ownerIsAlive = Number.isInteger(ownerPid) && ownerPid > 0;
      if (ownerIsAlive) {
        try {
          process.kill(ownerPid, 0);
        } catch (processError) {
          ownerIsAlive = processError?.code === 'EPERM';
        }
      }
      if (!ownerIsAlive) {
        const stalePath = `${lockPath}.${randomUUID()}.stale`;
        try {
          await rename(lockPath, stalePath);
          await unlink(stalePath);
        } catch (staleError) {
          if (staleError?.code !== 'ENOENT') throw staleError;
        }
        continue;
      }
      await delay(100);
    }
  }

  let released = false;
  const releaseSync = () => {
    if (released) return;
    released = true;
    try {
      if (readFileSync(lockPath, 'utf8') === token) unlinkSync(lockPath);
    } catch {}
  };
  const release = async () => {
    if (released) return;
    released = true;
    if (await readFile(lockPath, 'utf8').catch(() => '') === token) {
      await unlink(lockPath).catch(() => {});
    }
  };
  return { token, release, releaseSync };
}
