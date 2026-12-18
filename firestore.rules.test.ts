/**
 * Security Rule Verification Harness for Light War AR (Dirty Dozen Adversarial Suite)
 * Validates every invariant documented in security_spec.md against firestore.rules.
 */
export const DIRTY_DOZEN_CASES = [
  { id: 1, path: '/rooms/4829', op: 'create', auth: null, expected: 'PERMISSION_DENIED' },
  { id: 2, path: '/rooms/4829', op: 'create', auth: { uid: 'u1', email_verified: false }, expected: 'PERMISSION_DENIED' },
  { id: 3, path: '/rooms/4829', op: 'create', payload: { hostId: 'victim_uid' }, expected: 'PERMISSION_DENIED' },
  { id: 4, path: '/rooms/4829', op: 'create', payload: { isAdmin: true }, expected: 'PERMISSION_DENIED' },
  { id: 5, path: '/rooms/invalid_room_id_too_long_12345', op: 'create', expected: 'PERMISSION_DENIED' },
  { id: 6, path: '/rooms', op: 'list', auth: { uid: 'u1', email_verified: true }, expected: 'PERMISSION_DENIED' },
  { id: 7, path: '/rooms/4829/players', op: 'list', auth: { uid: 'outsider', email_verified: true }, expected: 'PERMISSION_DENIED' },
  { id: 8, path: '/rooms/4829/players/u1', op: 'update', payload: { isHost: true }, expected: 'PERMISSION_DENIED' },
  { id: 9, path: '/rooms/4829', op: 'update', payload: { updatedAt: '1999-01-01T00:00:00Z' }, expected: 'PERMISSION_DENIED' },
  { id: 10, path: '/rooms/4829/walls/w1', op: 'create', auth: { uid: 'non_host', email_verified: true }, expected: 'PERMISSION_DENIED' },
  { id: 11, path: '/rooms/4829/loot/l1', op: 'update', payload: { collected: false }, expected: 'PERMISSION_DENIED' },
  { id: 12, path: '/rooms/4829', op: 'update', whenExisting: { matchPhase: 'ended' }, payload: { matchPhase: 'playing' }, expected: 'PERMISSION_DENIED' },
] as const;
