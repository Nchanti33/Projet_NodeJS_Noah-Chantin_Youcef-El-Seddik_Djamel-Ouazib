// Tests pour le middleware RateLimiter — on vérifie la fenêtre glissante,
// le blocage après dépassement, l'isolation par IP et la réinitialisation
// après expiration de la fenêtre. On utilise les faux timers de Vitest pour
// ne pas attendre une vraie seconde dans les tests de sliding window.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RateLimiter } from '../middleware/rate-limit.ts';

// ─── RateLimiter ─────────────────────────────────────────────────────────────

describe('RateLimiter', () => {
  let limiter: RateLimiter;

  beforeEach(() => {
    vi.useFakeTimers();
    limiter = new RateLimiter(3, 1000);
  });

  afterEach(() => {
    limiter.cleanup();
    vi.useRealTimers();
  });

  // 3 requêtes pour une limite de 3 — toutes doivent passer
  it('allows requests under the limit', () => {
    expect(limiter.check('127.0.0.1').allowed).toBe(true);
    expect(limiter.check('127.0.0.1').allowed).toBe(true);
    expect(limiter.check('127.0.0.1').allowed).toBe(true);
  });

  // La 4ème requête dépasse le quota — blocked avec un retryAfter positif
  it('blocks after limit is exceeded', () => {
    limiter.check('127.0.0.1');
    limiter.check('127.0.0.1');
    limiter.check('127.0.0.1');
    const result = limiter.check('127.0.0.1');
    expect(result.allowed).toBe(false);
    expect(result.retryAfter).toBeGreaterThan(0);
  });

  // Chaque IP a son propre compteur — saturer 1.1.1.1 ne doit pas affecter 2.2.2.2
  it('tracks different IPs independently', () => {
    limiter.check('1.1.1.1');
    limiter.check('1.1.1.1');
    limiter.check('1.1.1.1');
    expect(limiter.check('2.2.2.2').allowed).toBe(true);
  });

  // Après expiration de la fenêtre (ici 1001ms), le compteur repart de zéro
  it('allows again after window expires', () => {
    limiter.check('127.0.0.1');
    limiter.check('127.0.0.1');
    limiter.check('127.0.0.1');
    expect(limiter.check('127.0.0.1').allowed).toBe(false);

    vi.advanceTimersByTime(1001);

    expect(limiter.check('127.0.0.1').allowed).toBe(true);
  });

  // cleanup() doit pouvoir être appelé sans planter, même s'il y a des timers actifs
  it('cleanup clears all timers', () => {
    limiter.check('127.0.0.1');
    limiter.cleanup();
    // Should not throw
  });
});
