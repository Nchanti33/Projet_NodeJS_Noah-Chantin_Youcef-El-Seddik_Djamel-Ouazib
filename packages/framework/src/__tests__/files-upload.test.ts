// Tests d'intégration pour handleUpload et serveFile avec un vrai système de
// fichiers — contrairement à files-extra.test.ts, on n'utilise pas de mocks fs.
// On écrit réellement dans un dossier temporaire pour s'assurer que l'upload
// complet (stream → disque) et la lecture fonctionnent de bout en bout.

import { describe, it, expect, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { Readable, Writable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleUpload, serveFile } from '../files/index.ts';

function makeReq(contentType: string, body: Buffer, xFilename?: string): IncomingMessage {
  const headers: Record<string, string | undefined> = {
    'content-type': contentType,
    'x-filename': xFilename,
  };
  const readable = Readable.from([body]);
  return Object.assign(readable, { headers }) as unknown as IncomingMessage;
}

const TEST_DIR = join(tmpdir(), `framework-test-${Date.now()}`);

// ─── handleUpload — real filesystem ─────────────────────────────────────────

describe('handleUpload — real filesystem', () => {
  // Body de 100 octets avec maxSize à 10 — doit exploser avec FILE_TOO_LARGE
  it('throws FILE_TOO_LARGE when body exceeds maxSize', async () => {
    await mkdir(TEST_DIR, { recursive: true });
    const bigBody = Buffer.alloc(100, 'x');
    const req = makeReq('image/jpeg', bigBody, 'photo.jpg');

    await expect(
      handleUpload(req, { uploadDir: TEST_DIR, maxSize: 10, allowedTypes: ['image/jpeg'] }),
    ).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });

    await rm(TEST_DIR, { recursive: true, force: true });
  });

  // Upload nominal : 50 octets de 'A', on vérifie que le fichier est bien écrit sur disque
  it('writes uploaded file to disk', async () => {
    await mkdir(TEST_DIR, { recursive: true });
    const body = Buffer.alloc(50, 'A');
    const req = makeReq('image/png', body, 'test.png');

    const result = await handleUpload(req, {
      uploadDir: TEST_DIR,
      maxSize: 1024 * 1024,
      allowedTypes: ['image/png'],
    });

    expect(result.filename).toMatch(/^[0-9a-f]{32}\.png$/);
    expect(result.size).toBe(50);

    await rm(TEST_DIR, { recursive: true, force: true });
  });
});

// ─── serveFile — real filesystem ─────────────────────────────────────────────

describe('serveFile — real filesystem', () => {
  // On upload d'abord un fichier, puis on le re-sert — on compare le contenu octet par octet
  it('streams an existing file', async () => {
    await mkdir(TEST_DIR, { recursive: true });

    // First upload a file
    const body = Buffer.alloc(50, 'B');
    const req = makeReq('image/webp', body, 'test.webp');
    const upload = await handleUpload(req, {
      uploadDir: TEST_DIR,
      maxSize: 1024 * 1024,
      allowedTypes: ['image/webp'],
    });

    // Create a real Writable + ServerResponse-ish mock
    let statusCode = 0;
    const bodyChunks: Buffer[] = [];
    const mockWritable = new Writable({
      write(chunk: Buffer, _enc, cb) { bodyChunks.push(chunk); cb(); },
    });

    const mockRes = Object.assign(mockWritable, {
      writeHead: vi.fn((code: number) => { statusCode = code; }),
      setHeader: vi.fn(),
      removeHeader: vi.fn(),
      headersSent: false,
    });

    await serveFile(mockRes as unknown as ServerResponse, TEST_DIR, upload.filename);
    expect(statusCode).toBe(200);
    expect(Buffer.concat(bodyChunks)).toEqual(body);

    await rm(TEST_DIR, { recursive: true, force: true });
  });
});
