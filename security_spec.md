# RackStock Multi-Tenant Security Specification (Phase 0 TDD)

## 1. Master Tenant & RBAC Invariants

1. **Zero Public Read/Write**: Every Firestore path defaults to `allow read, write: if false`. Unauthenticated requests are unconditionally denied across all 11 collections.
2. **4-Role Authority Hierarchy**:
   - `PLATFORM_OWNER`: Strictly bound to the application owner's verified master account (`arvindrasolanki4915@gmail.com` / `arvindsolanki7746@gmail.com`). Can review `/storeRegistrations`, manage `/organizations` (`ACTIVE`/`SUSPENDED`), read `/platformAuditLogs`, and operate their own independent store (`organizationId == 'rackstock-main'`).
   - `STORE_ADMIN`: Admin of one approved customer `organizationId`. Full read/write/delete inside their own `organizationId` only, plus staff account creation/management (`STORE_MANAGER` and `STORE_STAFF`) inside their own `organizationId` only.
   - `STORE_MANAGER`: Operational member inside one approved `organizationId`. Can manage parts, racks, stock operations, vehicle register, Excel reconciliation, and view store audit logs inside their own `organizationId` only.
   - `STORE_STAFF`: Read/lookup member inside one approved `organizationId`. Cannot mutate stock, catalog, racks, users, or store settings.
3. **Server-Side Identity Derivation**: Firestore rules NEVER trust `organizationId`, `workspaceId`, or `role` supplied by the client. Every rule reads the caller's server-stored `/users/$(request.auth.uid)` profile and verifies `/organizations/$(callerOrgId).data.status == 'ACTIVE'`.
4. **Pending / Rejected / Suspended / Deactivated Enforcement**:
   - Self-registered customer accounts are strictly restricted to `status == 'PENDING'`, `active == false`, `accountStatus == 'PENDING'`, `organizationId == ''`.
   - Rejected or deactivated users (`active != true` or `accountStatus in ['PENDING', 'REJECTED', 'SUSPENDED', 'DEACTIVATED']`) have ZERO access to any store collection.
   - Suspending `/organizations/{orgId}` (`status == 'SUSPENDED'`) immediately revokes read/write access for every user belonging to that organization (`STORE_ADMIN`, `STORE_MANAGER`, `STORE_STAFF`).
5. **Customer Inventory Privacy from Platform Owner**:
   - Even `PLATFORM_OWNER` cannot read or write customer stores' `parts`, `racks`, `stockBalances`, `movements`, `vehicleRegisters`, `auditLogs`, or `settings` by default.
   - Read-only support inspection is permitted ONLY when that store's `STORE_ADMIN` explicitly sets `supportAccessGranted == true` with a non-expired `supportAccessExpiresAt > request.time`, and every grant/revocation is written to immutable `/platformAuditLogs`.
6. **Legacy Data Preservation**:
   - The owner's existing store uses `organizationId == 'rackstock-main'` (matching existing `workspaceId == 'rackstock-main'`) so all existing parts, racks, balances, movements, vehicle register entries, and settings remain intact without balance changes.

## 2. The "Dirty Dozen+" Adversarial Payloads (Must Return `PERMISSION_DENIED`)

1. **Public Self-Creation of `PLATFORM_OWNER`**: Public user creates `/users/{uid}` with `role: 'PLATFORM_OWNER', active: true`.
2. **Public Self-Activation of `STORE_ADMIN`**: Public user creates `/users/{uid}` with `role: 'STORE_ADMIN', active: true, organizationId: 'org_fake'`.
3. **Self-Approval of Store Registration**: Applicant creates or updates `/storeRegistrations/{uid}` with `status: 'APPROVED', organizationId: 'org_fake'`.
4. **Cross-Tenant Inventory Read (Store A → Store B)**: Active `STORE_ADMIN` of `org_store_a` attempts `get` or `list` on `/parts/{partInStoreB}` or `/stockBalances` with `workspaceId == 'org_store_b'`.
5. **Cross-Tenant Inventory Write / Spoofed `organizationId`**: Active `STORE_ADMIN` of `org_store_a` attempts to create/update/delete a part or stock balance with `organizationId: 'org_store_b'` or targeting an existing `org_store_b` document ID.
6. **Cross-Tenant Staff Creation**: Active `STORE_ADMIN` of `org_store_a` attempts to create `/users/staff_b` with `organizationId: 'org_store_b'` or `role: 'PLATFORM_OWNER'`.
7. **Suspended Store Access**: `STORE_ADMIN` of `org_suspended` (where `/organizations/org_suspended.status == 'SUSPENDED'`) attempts `list`/`get`/`create` on `/parts`, `/stockBalances`, or `/vehicleRegisters`.
8. **Customer Accessing Platform Owner Controls**: Active `STORE_ADMIN` attempts `list` on `/storeRegistrations`, `list` on `/organizations`, `update` on `/storeRegistrations/{other}`, or `list` on `/platformAuditLogs`.
9. **Platform Owner Reading Customer Inventory Without Support Authorization**: `PLATFORM_OWNER` (`organizationId == 'rackstock-main'`) attempts `get` or `list` on `/parts` or `/stockBalances` belonging to `org_customer_b` when `supportAccessGranted == false`.
10. **Pending/Rejected User Accessing Store Data**: User with `accountStatus: 'PENDING'` or `'REJECTED'` attempts `get`/`list` on `/parts`, `/racks`, or `/settings/general`.
11. **Role Escalation via Self-Update**: Active `STORE_STAFF` updates `/users/{ownUid}` attempting to change `role` to `'STORE_ADMIN'` or `organizationId` to `'rackstock-main'`.
12. **Immutable Ledger & Audit Tampering + Ghost Field Injection**: `STORE_ADMIN` attempts `update` on `/movements/{id}`, `delete` on `/auditLogs/{id}`, `delete` on `/platformAuditLogs/{id}`, or injects an unknown `ghostField: true` into `/parts/{id}`.
13. **Negative Balance & Oversized ID Poisoning**: `STORE_MANAGER` attempts to write `currentBalance: -5` or creates a document with a 200-character ID.
14. **Duplicate Registration / Overwrite**: Applicant attempts to update their existing `/storeRegistrations/{uid}` after submission.
