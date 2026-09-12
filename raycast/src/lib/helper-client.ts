import { createConnection } from "node:net";

import { HELPER_VERSION } from "./helper-release";

const SOCKET_PATH = "/var/run/awdl-controller.sock";
const REQUEST_TIMEOUT_MILLISECONDS = 2000;

export type Mode = "blocked" | "allowed";
export type BootPolicy = "remember" | "blocked" | "allowed";

export interface HelperStatus {
  version: number;
  mode: Mode;
  /** Unix epoch seconds when a timed block ends. 0 means no deadline. */
  until: number;
  interfaceUp: boolean;
  interventions: number;
  boot: BootPolicy;
}

/** The socket is missing, so the daemon was never installed. */
export class HelperNotInstalledError extends Error {
  constructor() {
    super("The AWDL helper is not installed.");
    this.name = "HelperNotInstalledError";
  }
}

/** The socket exists but nothing listens, so the daemon stopped. */
export class HelperNotRunningError extends Error {
  constructor() {
    super("The AWDL helper is installed but not running.");
    this.name = "HelperNotRunningError";
  }
}

/** The socket rejected this user, who is not in the admin group. */
export class HelperPermissionError extends Error {
  constructor() {
    super(
      "This account may not control the AWDL helper. It must be an administrator.",
    );
    this.name = "HelperPermissionError";
  }
}

export class HelperVersionMismatchError extends Error {
  readonly installedVersion: number;

  constructor(installedVersion: number) {
    super(
      `The installed AWDL helper is version ${installedVersion}. This extension needs version ${HELPER_VERSION}.`,
    );
    this.name = "HelperVersionMismatchError";
    this.installedVersion = installedVersion;
  }
}

export class HelperRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HelperRequestError";
  }
}

interface HelperReply extends Partial<HelperStatus> {
  ok: boolean;
  error?: string;
}

function toClientError(error: NodeJS.ErrnoException): Error {
  switch (error.code) {
    case "ENOENT":
      return new HelperNotInstalledError();
    case "ECONNREFUSED":
      return new HelperNotRunningError();
    case "EACCES":
    case "EPERM":
      return new HelperPermissionError();
    default:
      return error;
  }
}

/**
 * Sends one line to the daemon and resolves with its single JSON reply.
 * The socket API is event based, so this is the one place that needs a manual
 * Promise wrapper.
 */
function send(command: string): Promise<HelperReply> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: SOCKET_PATH });
    let received = "";
    let settled = false;

    const finish = (outcome: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      outcome();
    };

    socket.setTimeout(REQUEST_TIMEOUT_MILLISECONDS);
    socket.on("timeout", () =>
      finish(() =>
        reject(
          new HelperRequestError("The AWDL helper did not answer in time."),
        ),
      ),
    );
    socket.on("error", (error: NodeJS.ErrnoException) =>
      finish(() => reject(toClientError(error))),
    );
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
    });

    socket.on("connect", () => socket.write(`${command}\n`));
    socket.on("end", () =>
      finish(() => {
        try {
          resolve(JSON.parse(received) as HelperReply);
        } catch {
          reject(
            new HelperRequestError(
              "The AWDL helper sent a reply that could not be read.",
            ),
          );
        }
      }),
    );
  });
}

async function requestStatus(command: string): Promise<HelperStatus> {
  const reply = await send(command);

  if (!reply.ok) {
    throw new HelperRequestError(
      reply.error ?? "The AWDL helper rejected the request.",
    );
  }
  if (reply.version !== HELPER_VERSION) {
    throw new HelperVersionMismatchError(reply.version ?? 0);
  }

  return {
    version: reply.version,
    mode: reply.mode ?? "allowed",
    until: reply.until ?? 0,
    interfaceUp: reply.interfaceUp ?? false,
    interventions: reply.interventions ?? 0,
    boot: reply.boot ?? "remember",
  };
}

export async function getStatus(): Promise<HelperStatus> {
  return await requestStatus("status");
}

/** Blocks AWDL. Pass Unix epoch seconds to end the block at a set time. */
export async function block(until?: number): Promise<HelperStatus> {
  return await requestStatus(
    until === undefined ? "block" : `block ${Math.floor(until)}`,
  );
}

export async function allow(): Promise<HelperStatus> {
  return await requestStatus("allow");
}

export async function setBootPolicy(policy: BootPolicy): Promise<HelperStatus> {
  return await requestStatus(`boot ${policy}`);
}

/** True when the helper must be installed or updated before commands work. */
export function isSetupError(error: unknown): boolean {
  return (
    error instanceof HelperNotInstalledError ||
    error instanceof HelperNotRunningError ||
    error instanceof HelperVersionMismatchError
  );
}
