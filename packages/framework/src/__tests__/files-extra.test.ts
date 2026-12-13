// Cas complémentaires pour resolveInside, serveFile et handleUpload — les tests
// de base dans files.test.ts couvrent les cas évidents, ici on complète avec
// des scénarios plus fins : fichiers manquants, répertoires, types MIME, et
// la mécanique d'upload avec un vrai mock de stream. Les mocks fs sont définis
// au niveau du module pour tout isoler du vrai système de fichiers.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveInside, UploadError, handleUpload, serveFile } from '../files/index.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';

// ─── resolveInside — additional cases ───────────────────────────────────────

describe('resolveInside — additional cases', () => {
  // Juste un nom sans chemin — doit passer sans souci
  it('handles filename that is just a name (no directory)', () => {
    const result = resolveInside('/uploads', 'generated-file.webp');
    expect(result).toContain('generated-file.webp');
  });
});

// ─── serveFile ───────────────────────────────────────────────────────────────

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: vi.fn(),
    mkdir: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    createReadStream: vi.fn(),
    createWriteStream: vi.fn(),
  };
});

vi.mock('node:stream/promises', () => ({
  pipeline: vi.fn().mockResolvedValue(undefined),
}));

import { stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';

function makeRes() {
  const res = {
    writeHead: vi.fn(),
    end: vi.fn(),
    setHeader: vi.fn(),
    removeHeader: vi.fn(),
  } as unknown as ServerResponse;
  return res;
}

// ─── serveFile ───────────────────────────────────────────────────────────────

describe('serveFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // stat lève une erreur ENOENT — on doit recevoir un 404 propre
  it('returns 404 when file does not exist', async () => {
    (stat as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('ENOENT'));
    const res = makeRes();
    await serveFile(res, '/uploads', 'nonexistent.jpg');
    expect((res.writeHead as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(404);
  });

  // stat réussit mais isFile() retourne false — c'est un dossier, pas un fichier
  it('returns 404 when path is a directory', async () => {
    (stat as ReturnType<typeof vi.fn>).mockResolvedValue({ isFile: () => false, size: 0 });
    const res = makeRes();
    await serveFile(res, '/uploads', 'somedir');
    expect((res.writeHead as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(404);
  });

  // Fichier .jpg valide — on vérifie le 200 et le bon Content-Type image/jpeg
  it('streams file with correct content type for jpg', async () => {
    (stat as ReturnType<typeof vi.fn>).mockResolvedValue({ isFile: () => true, size: 1024 });
    const fakeStream = { pipe: vi.fn() };
    (createReadStream as ReturnType<typeof vi.fn>).mockReturnValue(fakeStream);

    const res = makeRes();
    await serveFile(res, '/uploads', 'photo.jpg');

    expect((res.writeHead as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(200);
    const headers = (res.writeHead as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as Record<string, string>;
    expect(headers?.['Content-Type']).toBe('image/jpeg');
  });

  // Extension inconnue — le fallback doit être application/octet-stream
  it('uses octet-stream for unknown extensions', async () => {
    (stat as ReturnType<typeof vi.fn>).mockResolvedValue({ isFile: () => true, size: 512 });
    const fakeStream = { pipe: vi.fn() };
    (createReadStream as ReturnType<typeof vi.fn>).mockReturnValue(fakeStream);

    const res = makeRes();
    await serveFile(res, '/uploads', 'data.xyz');

    const headers = (res.writeHead as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as Record<string, string>;
    expect(headers?.['Content-Type']).toBe('application/octet-stream');
  });

  // On re-vérifie la sécurité traversal dans le contexte de serveFile
  it('throws UploadError on path traversal', () => {
    const res = makeRes();
    expect(() => resolveInside('/uploads', '../../../etc/passwd')).toThrow(UploadError);
  });
});

// ─── handleUpload ────────────────────────────────────────────────────────────

describe('handleUpload', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeReq(contentType: string, xFilename?: string): IncomingMessage {
    const headers: Record<string, string> = { 'content-type': contentType };
    if (xFilename) headers['x-filename'] = xFilename;
    return {
      headers,
      [Symbol.asyncIterator]: async function* () {
        yield Buffer.from('hello world');
      },
    } as unknown as IncomingMessage;
  }

  // Type MIME non autorisé — on attend un rejet avec le code INVALID_FILE_TYPE
  it('throws INVALID_FILE_TYPE for disallowed type', async () => {
    const req = makeReq('application/pdf');
    await expect(
      handleUpload(req, { uploadDir: '/uploads', maxSize: 1024 * 1024, allowedTypes: ['image/jpeg'] }),
    ).rejects.toMatchObject({ code: 'INVALID_FILE_TYPE' });
  });

  // Type autorisé avec nom de fichier original — on vérifie le nom généré et le MIME retourné
  it('uploads file with allowed type', async () => {
    const { createWriteStream } = await import('node:fs');
    const mockStream = { write: vi.fn(), end: vi.fn() };
    (createWriteStream as ReturnType<typeof vi.fn>).mockReturnValue(mockStream);

    const req = makeReq('image/jpeg', 'photo.jpg');
    const result = await handleUpload(req, {
      uploadDir: '/uploads',
      maxSize: 1024 * 1024,
      allowedTypes: ['image/jpeg'],
    });

    expect(result.mimeType).toBe('image/jpeg');
    expect(result.filename).toMatch(/^[0-9a-f]{32}\.jpg$/);
    expect(result.originalName).toBe('photo.jpg');
  });
});
