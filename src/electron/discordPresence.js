import { randomUUID } from 'crypto';
import net from 'net';
import os from 'os';
import path from 'path';

const clientId = '818936529484906596';
const retryDelay = 5000;
const handshakeTimeout = 2000;

function socketPaths() {
  if (process.platform === 'win32') {
    return Array.from(
      { length: 10 },
      (_, id) => `\\\\?\\pipe\\discord-ipc-${id}`
    );
  }

  const runtimeDir =
    process.env.XDG_RUNTIME_DIR ||
    (process.platform === 'linux'
      ? `/run/user/${process.getuid()}`
      : undefined);
  const directories = [runtimeDir, os.tmpdir(), '/tmp'];
  if (process.platform === 'linux') {
    directories.push(path.join(runtimeDir, 'app/com.discordapp.Discord'));
  }

  return [...new Set(directories.filter(Boolean))].flatMap(directory =>
    Array.from({ length: 10 }, (_, id) =>
      path.join(directory, `discord-ipc-${id}`)
    )
  );
}

function send(socket, opcode, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  const header = Buffer.alloc(8);
  header.writeUInt32LE(opcode, 0);
  header.writeUInt32LE(body.length, 4);
  socket.write(Buffer.concat([header, body]));
}

export function createDiscordPresence(log) {
  let socket;
  let retry;
  let ready = false;
  let activity;

  function publish() {
    const { timestamps, ...presence } = activity;
    send(socket, 1, {
      cmd: 'SET_ACTIVITY',
      args: {
        pid: process.pid,
        activity: {
          ...presence,
          timestamps: timestamps?.end > Date.now() ? timestamps : undefined,
        },
      },
      nonce: randomUUID(),
    });
  }

  function connect(paths, index) {
    if (index === paths.length) {
      retry = setTimeout(() => {
        retry = undefined;
        connect(socketPaths(), 0);
      }, retryDelay);
      retry.unref();
      return;
    }

    const connection = net.createConnection(paths[index]);
    socket = connection;
    let buffer = Buffer.alloc(0);

    connection.setTimeout(handshakeTimeout, () => connection.destroy());
    connection.once('connect', () => {
      send(connection, 0, { v: 1, client_id: clientId });
    });
    connection.on('error', () => connection.destroy());
    connection.once('close', () => {
      if (socket !== connection) return;
      socket = undefined;
      const next = ready ? paths.length : index + 1;
      ready = false;
      connect(paths, next);
    });
    connection.on('data', chunk => {
      if (socket !== connection) return;
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 8) {
        const opcode = buffer.readUInt32LE(0);
        const length = buffer.readUInt32LE(4);
        if (length > 1024 * 1024) {
          connection.destroy();
          return;
        }
        if (buffer.length < length + 8) return;

        let payload;
        try {
          payload = JSON.parse(buffer.toString('utf8', 8, length + 8));
        } catch {
          connection.destroy();
          return;
        }
        buffer = buffer.subarray(length + 8);

        if (opcode === 2) {
          connection.destroy();
          return;
        }
        if (opcode === 3) send(connection, 4, payload);
        if (opcode === 1 && payload?.evt === 'READY' && !ready) {
          connection.setTimeout(0);
          ready = true;
          publish();
        }
        if (opcode === 1 && payload?.evt === 'ERROR') {
          log(`Discord Rich Presence: ${payload.data?.message ?? 'RPC error'}`);
        }
      }
    });
  }

  return {
    update(presence) {
      activity = presence;
      if (ready) publish();
      else if (!socket && !retry) connect(socketPaths(), 0);
    },
    stop() {
      clearTimeout(retry);
      retry = undefined;
      const connection = socket;
      socket = undefined;
      ready = false;
      activity = undefined;
      connection?.destroy();
    },
  };
}
