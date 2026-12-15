export interface TestRunLockOptions {
  inheritedToken?: string;
  lockPath?: string;
}

export interface TestRunLock {
  token: string;
  release(): Promise<void>;
  releaseSync(): void;
}

export function acquireTestRunLock(options?: TestRunLockOptions): Promise<TestRunLock>;
