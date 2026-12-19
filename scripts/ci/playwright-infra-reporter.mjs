import {closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import process from 'node:process';

// Safe structural signal only: never write messages, stacks, paths or test data.
function hasInfrastructureStep(steps) {
  if (!Array.isArray(steps)) return false;
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    if ((step.category === 'fixture' || step.category === 'hook') && step.error) return true;
    if (hasInfrastructureStep(step.steps)) return true;
  }
  return false;
}

export default class PlaywrightInfrastructureReporter {
  constructor() {
    this.infrastructureFailure = false;
  }

  onError() {
    this.infrastructureFailure = true;
  }

  onTestEnd(test, result) {
    if (result && hasInfrastructureStep(result.steps)) this.infrastructureFailure = true;
  }

  onEnd() {
    const target = process.env.GOAL_LOOP_PLAYWRIGHT_SIGNAL;
    if (typeof target !== 'string' || target.length === 0) {
      throw new Error('Playwright infrastructure signal path is not configured');
    }
    const text = JSON.stringify({version: 1, infrastructureFailure: this.infrastructureFailure === true});
    const temp = target + '.' + process.pid + '.' + Date.now() + '.tmp';
    let fd;
    try {
      fd = openSync(temp, 'wx');
      writeFileSync(fd, text);
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(temp, target);
    } catch {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {}
      }
      try {
        rmSync(temp, {force: true});
      } catch {}
      throw new Error('Playwright infrastructure signal could not be written');
    }
  }
}
