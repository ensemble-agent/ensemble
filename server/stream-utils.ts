import { Readable, Writable } from 'node:stream';

export function nodeReadableToWeb(stream: Readable): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      stream.on('data', (chunk: Buffer | string) => {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : new Uint8Array(chunk);
        controller.enqueue(bytes);
      });
      stream.on('end', () => {
        try {
          controller.close();
        } catch {
          // ignore already closed
        }
      });
      stream.on('error', (err) => {
        try {
          controller.error(err);
        } catch {
          // ignore
        }
      });
    },
    cancel() {
      stream.destroy();
    },
  });
}

export function nodeWritableToWeb(stream: Writable): WritableStream<Uint8Array> {
  return new WritableStream<Uint8Array>({
    write(chunk) {
      return new Promise<void>((resolve, reject) => {
        const ok = stream.write(chunk, (err) => {
          if (err) reject(err);
        });
        if (ok) {
          resolve();
        } else {
          stream.once('drain', resolve);
        }
      });
    },
    close() {
      return new Promise<void>((resolve) => {
        if (stream.writableEnded) {
          resolve();
          return;
        }
        stream.end(() => resolve());
      });
    },
    abort(reason) {
      stream.destroy(reason instanceof Error ? reason : new Error(String(reason)));
    },
  });
}
