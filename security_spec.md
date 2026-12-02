# Smart Time Attendance — Security Specification (Phase 0)

## 1. Data Invariants

1. **Identity & Privilege Isolation**: No user may read or modify another user's PII (`users/{userId}`) unless verified as `isAdmin()` or strictly scoped `isOwner(userId)` (no privilege escalation of `role`, `permissions`, `account_locked`, or `passwordHash`).
2. **Department & Attendance Ownership**: An attendance record (`attendance/{attendanceId}`) must always bind `userId` to the creating authenticated UID (`request.auth.uid`) unless written by a verified admin, and must reference an existing `departments/{departmentId}` or verified valid department ID.
3. **Immutability Guarantees**: `id`, `userId`, `createdAt`, and attendance `timestamp`/`date`/`time` cannot be silently tampered with by non-admin accounts after check-in/out creation.
4. **Strict Size & Type Boundaries**: Every string and array field is bounded (`.size() <= MAX`), preventing Denial-of-Wallet 1 MiB document poisoning or junk document IDs (`^[a-zA-Z0-9_-]+$`, `<= 128` chars).
5. **No Blanket Collection Reads / Client Query Delegation**: Every `allow list` rule enforces explicit `resource.data` predicates directly in rules without delegating filtering to client queries and without calling `get()`/`exists()` inside list rules.
6. **Audit & Backup Immutability**: `audit_logs`, `backups`, and `system_backup` are tamper-evident (non-admin accounts cannot create, alter, or delete backups or erase audit logs).

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)

1. **Unauthenticated Global Read**: `GET /users/usr_admin` with `auth = null` -> `PERMISSION_DENIED`.
2. **Self Role Escalation on Create**: `CREATE /users/uid_emp` setting `role: "ROLE_SUPER_ADMIN"` as normal user -> `PERMISSION_DENIED`.
3. **Self Role Escalation on Update (Shadow Field)**: `UPDATE /users/uid_emp` mutating `{ role: "ROLE_ADMIN", isVerified: true }` -> `PERMISSION_DENIED`.
4. **Ghost Field Injection on Attendance**: `CREATE /attendance/att_1` including unexpected `{ extraGhostFlag: true }` -> `PERMISSION_DENIED`.
5. **Cross-User Attendance Forgery**: `CREATE /attendance/att_2` with `userId: "someone_else"` -> `PERMISSION_DENIED`.
6. **Cross-User PII Read**: `GET /users/uid_other` by non-admin employee -> `PERMISSION_DENIED`.
7. **Unverified Admin Email Spoof**: `READ /audit_logs/log_1` with admin token claim where `email_verified == false` -> `PERMISSION_DENIED`.
8. **Blanket Attendance List Query**: `LIST /attendance` without owner filter by non-admin -> `PERMISSION_DENIED`.
9. **Oversized Document ID Poisoning**: `CREATE /attendance/<200-char-invalid-id!@#>` -> `PERMISSION_DENIED`.
10. **Oversized Note / String Poisoning**: `CREATE /attendance/att_3` with 10,000-character `note` -> `PERMISSION_DENIED`.
11. **Non-Admin Settings Tampering**: `UPDATE /settings/global` setting `enforceLocationGeofence: false` by employee -> `PERMISSION_DENIED`.
12. **Audit Log Deletion / Backups Overwrite**: `DELETE /audit_logs/log_1` or `CREATE /system_backup/fake` by non-admin -> `PERMISSION_DENIED`.
