# Light War AR Security Specification

## 1. Data Invariants
1. All writes and reads require an authenticated user with `request.auth.token.email_verified == true`.
2. Every room (`/rooms/{roomId}`) must use a strict 4-digit numeric ID matching `^[0-9]{4}$`, and `hostId` is immutable after creation and must equal `request.auth.uid`.
3. Every subcollection (`/players`, `/loot`, `/walls`, `/events`) enforces the Master Gate (`exists(/databases/$(database)/documents/rooms/$(roomId))`) and restricts reads/lists strictly to members of that room (`exists(.../players/$(request.auth.uid))` or `hostId == request.auth.uid`).
4. Player documents (`/rooms/{roomId}/players/{playerDocId}`) are keyed by `request.auth.uid`, enforce `id == ownerId == request.auth.uid` immutably, and restrict non-self combat updates strictly to combat/revive fields during `playing`.
5. Room `matchPhase` locks once `ended`, allowing only `hostId` to execute an explicit reset back to `countdown`.
6. Every `createdAt` and `updatedAt` timestamp must equal `request.time`.

## 2. The "Dirty Dozen" Attack Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read/write to `/rooms/4829`.
2. Unverified email (`email_verified: false`) attempting `create` on `/rooms/4829`.
3. Identity spoofing on room create (`hostId != request.auth.uid`).
4. Shadow field injection (`{ ..., isAdmin: true }`) on `/rooms/4829` or `/players/{uid}`.
5. Path ID poisoning (`/rooms/../../../../etc/passwd` or 1.5KB room ID).
6. Blanket room list scraping (`list` `/rooms` without `where('hostId', '==', uid)`).
7. Non-member reading/listing GPS locations in `/rooms/4829/players`.
8. Player forging `isHost: true` or mutating `ownerId` / `createdAt` during update.
9. Client-spoofed `createdAt` / `updatedAt` timestamps not matching `request.time`.
10. Non-host creating cover walls in `/rooms/4829/walls/{wallId}`.
11. Re-collecting already collected loot (`existing().collected == true -> false`).
12. Mutating room `safeZone` or `matchPhase` after terminal state `matchPhase == 'ended'` as non-host.
