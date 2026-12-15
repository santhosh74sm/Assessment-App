import '../testRuntime.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { createHealthRouter } from './health.ts';

interface FakeMongoState {
  readyState: number;
  databaseName: string;
  expectedDatabaseName: string;
}

function connectionInfo(state: FakeMongoState) {
  const isConnected = state.readyState === 1 && state.databaseName === state.expectedDatabaseName;
  return {
    isConnected,
    readyState: state.readyState,
    status: isConnected ? 'connected' as const : 'disconnected' as const,
  };
}

async function withHealthServer<T>(
  getConnectionInfo: () => ReturnType<typeof connectionInfo>,
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const app = express();
  app.use(createHealthRouter(getConnectionInfo));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Health test server did not bind a TCP port.');

  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

test('/health remains live with MongoDB disconnected', async () => {
  const state = { readyState: 0, databaseName: '', expectedDatabaseName: 'puzzles_assessment_local_test' };
  await withHealthServer(() => connectionInfo(state), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, 'ok');
  });
});

test('/api/health returns 503 and not_ready when MongoDB is disconnected', async () => {
  const state = { readyState: 0, databaseName: '', expectedDatabaseName: 'puzzles_assessment_local_test' };
  await withHealthServer(() => connectionInfo(state), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health`);
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.status, 'not_ready');
    assert.deepEqual(body.database, { status: 'disconnected', readyState: 0 });
  });
});

test('/api/health returns 503 when MongoDB is connected to the wrong database', async () => {
  const state = {
    readyState: 1,
    databaseName: 'puzzles_assessment_dev',
    expectedDatabaseName: 'puzzles_assessment_local_test',
  };
  await withHealthServer(() => connectionInfo(state), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health`);
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.status, 'not_ready');
    assert.equal(body.database.status, 'disconnected');
  });
});

test('/api/health returns 200 with existing fields when connected to the expected database', async () => {
  const state = {
    readyState: 1,
    databaseName: 'puzzles_assessment_local_test',
    expectedDatabaseName: 'puzzles_assessment_local_test',
  };
  await withHealthServer(() => connectionInfo(state), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'Puzzles Assessment Engine (Node.js + Express)');
    assert.equal(body.database.status, 'connected');
    assert.equal(body.database.readyState, 1);
    assert.equal(typeof body.uptime, 'number');
  });
});

test('/api/health reflects MongoDB disconnect and reconnect transitions', async () => {
  const state = {
    readyState: 1,
    databaseName: 'puzzles_assessment_local_test',
    expectedDatabaseName: 'puzzles_assessment_local_test',
  };
  await withHealthServer(() => connectionInfo(state), async (baseUrl) => {
    let response = await fetch(`${baseUrl}/api/health`);
    assert.equal(response.status, 200);

    state.readyState = 0;
    response = await fetch(`${baseUrl}/api/health`);
    assert.equal(response.status, 503);

    state.readyState = 1;
    response = await fetch(`${baseUrl}/api/health`);
    assert.equal(response.status, 200);
  });
});
