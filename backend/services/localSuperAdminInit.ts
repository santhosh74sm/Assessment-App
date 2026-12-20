import readline from 'node:readline';
import { StringDecoder } from 'node:string_decoder';
import type { Connection } from 'mongoose';
import mongoose from 'mongoose';
import { UserModel } from '../../database/models.ts';
import { validatePassword } from '../../shared/passwordPolicy.ts';
import {
  FirstAdminBootstrapError,
  getConnectedDatabaseName,
  hasSuperAdmin,
  isUsernameTaken,
  provisionInitialSuperAdmin,
  validateSuperAdminUsername,
  type BootstrapDependencies,
} from './firstAdminBootstrap.ts';
import { hashPassword } from './passwordService.ts';

export class TerminalCancelledError extends Error {
  constructor() {
    super('Initialization cancelled by operator.');
    this.name = 'TerminalCancelledError';
  }
}

export class TerminalClosedError extends Error {
  constructor() {
    super('Standard input closed during initialization.');
    this.name = 'TerminalClosedError';
  }
}

export interface TerminalStreamInput extends NodeJS.ReadableStream {
  isTTY?: boolean;
  isRaw?: boolean;
  setRawMode?: (mode: boolean) => this;
  destroyed?: boolean;
  readableEnded?: boolean;
}

export interface TerminalStreamOutput extends NodeJS.WritableStream {
  isTTY?: boolean;
}

export interface LocalInitIO {
  input: TerminalStreamInput;
  output: TerminalStreamOutput;
  readLine?: (prompt: string) => Promise<string>;
  readSecret?: (prompt: string) => Promise<string>;
}

export type LocalSuperAdminStartupResult =
  | { status: 'exists'; dbName: string }
  | { status: 'created'; dbName: string }
  | { status: 'cancelled'; dbName: string; exitCode: number }
  | { status: 'blocked'; dbName: string; reason: 'production' | 'non-local-env' | 'non-interactive' | 'stdin-closed'; exitCode: number }
  | { status: 'failed'; dbName: string; exitCode: number };

export interface LocalSuperAdminStartupOptions {
  connection?: Connection;
  userModel?: typeof UserModel;
  env?: NodeJS.ProcessEnv;
  io?: LocalInitIO;
  bootstrapOverrides?: Partial<BootstrapDependencies>;
  hashFn?: (password: string) => Promise<string>;
}

/** Strict production check matching existing environment conventions. */
export function isProductionEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const appEnv = env.APP_ENV?.trim().toLowerCase();
  return nodeEnv === 'production' || appEnv === 'production';
}

/**
 * Fail-closed allowlist for local interactive Super Admin initialization.
 * Unknown, staging, test, and production environments never enable interactive prompts.
 */
export function isLocalDevelopmentEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const appEnv = env.APP_ENV?.trim().toLowerCase();

  if (appEnv && appEnv !== 'development' && appEnv !== 'local') {
    return false;
  }
  if (nodeEnv === 'development' || nodeEnv === 'local') {
    return true;
  }
  // Allow explicit local `npm run dev` when NODE_ENV is unset.
  if (!nodeEnv && env.npm_lifecycle_event === 'dev') {
    return true;
  }
  return false;
}

export function isInteractiveTerminal(
  input: TerminalStreamInput = process.stdin,
  output: TerminalStreamOutput = process.stdout,
): boolean {
  return Boolean(
    input &&
    output &&
    input.isTTY === true &&
    output.isTTY === true &&
    !input.destroyed &&
    !input.readableEnded,
  );
}

/** Read a visible line from an interactive terminal, handling Ctrl+C and closed stdin safely. */
export function readVisibleLine(
  prompt: string,
  input: TerminalStreamInput = process.stdin,
  output: TerminalStreamOutput = process.stdout,
): Promise<string> {
  if (input.destroyed || input.readableEnded) {
    return Promise.reject(new TerminalClosedError());
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const rl = readline.createInterface({
      input,
      output,
      terminal: Boolean(input.isTTY && output.isTTY),
    });

    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      rl.removeListener('SIGINT', onSigint);
      rl.removeListener('close', onClose);
      input.removeListener('end', onEnd);
      rl.close();
      cb();
    };

    const onSigint = () => {
      output.write('\n');
      finish(() => reject(new TerminalCancelledError()));
    };

    const onClose = () => {
      finish(() => reject(new TerminalClosedError()));
    };

    const onEnd = () => {
      finish(() => reject(new TerminalClosedError()));
    };

    rl.once('SIGINT', onSigint);
    rl.once('close', onClose);
    input.once('end', onEnd);

    rl.question(prompt, (answer) => {
      finish(() => resolve(answer));
    });
  });
}

/**
 * Read a secret line with zero echo using raw TTY mode when available.
 * Always restores terminal raw mode and listeners on completion, Ctrl+C, EOF, or error.
 */
export function readHiddenLine(
  prompt: string,
  input: TerminalStreamInput = process.stdin,
  output: TerminalStreamOutput = process.stdout,
): Promise<string> {
  if (input.destroyed || input.readableEnded) {
    return Promise.reject(new TerminalClosedError());
  }
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    return Promise.reject(new TerminalClosedError());
  }

  const previousRawMode = Boolean(input.isRaw);
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let escapeState: 'none' | 'esc' | 'csi' | 'ss3' = 'none';
  let settled = false;

  output.write(prompt);

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      input.removeListener('data', onData);
      input.removeListener('end', onClosed);
      input.removeListener('close', onClosed);
      input.removeListener('error', onError);
      try {
        input.setRawMode?.(previousRawMode);
      } catch {
        // Ignore restoration errors if stream has already been torn down.
      }
      if (typeof (input as NodeJS.ReadStream).pause === 'function') {
        (input as NodeJS.ReadStream).pause();
      }
      output.write('\n');
    };

    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      cb();
    };

    const onClosed = () => finish(() => reject(new TerminalClosedError()));
    const onError = (err: Error) => finish(() => reject(err));

    const processText = (text: string) => {
      for (const ch of text) {
        if (escapeState === 'esc') {
          if (ch === '[') escapeState = 'csi';
          else if (ch === 'O') escapeState = 'ss3';
          else escapeState = 'none';
          continue;
        }
        if (escapeState === 'csi') {
          const code = ch.charCodeAt(0);
          if (code >= 0x40 && code <= 0x7e) escapeState = 'none';
          continue;
        }
        if (escapeState === 'ss3') {
          escapeState = 'none';
          continue;
        }

        if (ch === '\x1b') {
          escapeState = 'esc';
          continue;
        }
        if (ch === '\x03') {
          // Ctrl+C
          finish(() => reject(new TerminalCancelledError()));
          return;
        }
        if (ch === '\x04') {
          // Ctrl+D (EOF)
          finish(() => reject(new TerminalClosedError()));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          const value = buffer;
          buffer = '';
          finish(() => resolve(value));
          return;
        }
        if (ch === '\x7f' || ch === '\x08') {
          if (buffer.length > 0) {
            const chars = Array.from(buffer);
            chars.pop();
            buffer = chars.join('');
          }
          continue;
        }
        // Ignore non-printable ASCII control characters while preserving exact printable text and spaces.
        const codePoint = ch.codePointAt(0) ?? 0;
        if (codePoint < 0x20) {
          continue;
        }
        buffer += ch;
      }
    };

    const onData = (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      processText(text);
    };

    try {
      input.setRawMode?.(true);
      if (typeof (input as NodeJS.ReadStream).resume === 'function') {
        (input as NodeJS.ReadStream).resume();
      }
      input.on('data', onData);
      input.once('end', onClosed);
      input.once('close', onClosed);
      input.once('error', onError);
    } catch (err) {
      finish(() => reject(err));
    }
  });
}

function assertConnectionStillMatches(connection: Connection, expectedDbName: string): void {
  const activeDbName = getConnectedDatabaseName(connection);
  if (activeDbName !== expectedDbName) {
    throw new FirstAdminBootstrapError(
      'BOOTSTRAP_UNAVAILABLE',
      'Active database connection changed during initialization.',
    );
  }
}

function safeBootstrapErrorMessage(error: unknown): string {
  if (error instanceof FirstAdminBootstrapError) {
    return error.message;
  }
  const errorName = error instanceof Error && typeof error.name === 'string' ? error.name : 'UnknownError';
  return `Unable to initialize Super Admin (${errorName}).`;
}

/**
 * Check for at least one Super Admin on the active connected database and, only in an
 * interactive local development terminal when none exists, run the guided setup flow.
 */
export async function runLocalSuperAdminStartup(
  options: LocalSuperAdminStartupOptions = {},
): Promise<LocalSuperAdminStartupResult> {
  const connection = options.connection ?? mongoose.connection;
  const userModel = options.userModel ?? UserModel;
  const env = options.env ?? process.env;
  const io: LocalInitIO = options.io ?? { input: process.stdin, output: process.stdout };
  const write = (text: string) => { io.output.write(text); };
  const promptLine = io.readLine ?? ((prompt: string) => readVisibleLine(prompt, io.input, io.output));
  const promptSecret = io.readSecret ?? ((prompt: string) => readHiddenLine(prompt, io.input, io.output));
  const hashFn = options.hashFn ?? hashPassword;

  let dbName = '';
  try {
    dbName = getConnectedDatabaseName(connection);
  } catch (error) {
    write(`Error: ${safeBootstrapErrorMessage(error)}\n`);
    return { status: 'failed', dbName: 'none', exitCode: 1 };
  }

  let exists = false;
  try {
    exists = await hasSuperAdmin(userModel);
  } catch (error) {
    write(`Connected database: ${dbName}\n`);
    write(`Error: Unable to verify Super Admin existence (${safeBootstrapErrorMessage(error)})\n`);
    return { status: 'failed', dbName, exitCode: 1 };
  }

  write(`Connected database: ${dbName}\n`);

  if (exists) {
    write('Super Admin: Exists\n');
    return { status: 'exists', dbName };
  }

  write('Super Admin: Not found\n');

  if (isProductionEnvironment(env)) {
    write('Error: No Super Admin account exists in this database. Interactive initialization is disabled in production; startup aborted.\n');
    return { status: 'blocked', dbName, reason: 'production', exitCode: 1 };
  }

  if (!isLocalDevelopmentEnvironment(env)) {
    write('Error: No Super Admin account exists in this database. Interactive initialization is permitted only in a local development environment; startup aborted.\n');
    return { status: 'blocked', dbName, reason: 'non-local-env', exitCode: 1 };
  }

  if (!isInteractiveTerminal(io.input, io.output)) {
    write('Error: No Super Admin account exists in this database. An interactive terminal (TTY) is required for local initialization; startup aborted.\n');
    return { status: 'blocked', dbName, reason: 'non-interactive', exitCode: 1 };
  }

  write('\n');

  try {
    while (true) {
      const answer = (await promptLine('Create account in this database? (y/n): ')).trim().toLowerCase();
      if (answer === 'n' || answer === 'no') {
        write('Initialization cancelled. Exiting without creating an account.\n');
        return { status: 'cancelled', dbName, exitCode: 0 };
      }
      if (answer === 'y' || answer === 'yes') {
        break;
      }
      write("Invalid input. Please enter 'y' or 'n'.\n");
    }

    while (true) {
      let username = '';
      while (true) {
        const rawUsername = await promptLine('Enter username: ');
        const validation = validateSuperAdminUsername(rawUsername);
        if (!validation.valid) {
          write(`${validation.error}\n`);
          continue;
        }
        assertConnectionStillMatches(connection, dbName);
        const taken = await isUsernameTaken(validation.username, userModel);
        if (taken) {
          write('Username already exists. Please choose a different username.\n');
          continue;
        }
        username = validation.username;
        break;
      }

      let password = '';
      while (true) {
        const enteredPassword = await promptSecret('Enter password: ');
        const passwordValidation = validatePassword(enteredPassword);
        if (!passwordValidation.valid) {
          write(`${passwordValidation.error}\n`);
          continue;
        }
        if (enteredPassword.toLowerCase() === username.toLowerCase()) {
          write('Please choose a password different from your username or ID.\n');
          continue;
        }
        const confirmedPassword = await promptSecret('Confirm password: ');
        if (confirmedPassword !== enteredPassword) {
          write('Passwords do not match. Please try again.\n');
          continue;
        }
        password = enteredPassword;
        break;
      }

      const passwordHash = await hashFn(password);
      assertConnectionStillMatches(connection, dbName);

      try {
        const result = await provisionInitialSuperAdmin(
          {
            username,
            passwordHash,
            mustChangePassword: false,
          },
          { userModel, ...options.bootstrapOverrides },
        );

        if (result.status === 'already-exists') {
          write('Super Admin already exists in this database. Continuing startup.\n');
          return { status: 'exists', dbName };
        }

        write('Super Admin created successfully.\n');
        return { status: 'created', dbName };
      } catch (error) {
        if (error instanceof FirstAdminBootstrapError && error.code === 'USERNAME_TAKEN') {
          write(`${error.message}\n`);
          continue;
        }
        throw error;
      }
    }
  } catch (error) {
    if (error instanceof TerminalCancelledError) {
      write('Initialization cancelled.\n');
      return { status: 'cancelled', dbName, exitCode: 130 };
    }
    if (error instanceof TerminalClosedError) {
      write('Error: Standard input closed during initialization; startup aborted.\n');
      return { status: 'blocked', dbName, reason: 'stdin-closed', exitCode: 1 };
    }
    write(`Error: ${safeBootstrapErrorMessage(error)} Startup aborted.\n`);
    return { status: 'failed', dbName, exitCode: 1 };
  }
}
