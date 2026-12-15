import 'dotenv/config';

if (
  !process.env.NODE_TEST_CONTEXT &&
  process.env.APP_ENV !== 'test' &&
  process.env.NODE_ENV !== 'test'
) {
  throw new Error('Test runtime bootstrap must only be loaded by an explicit Node.js test run.');
}

process.env.APP_ENV = 'test';
await import('./database.ts');
