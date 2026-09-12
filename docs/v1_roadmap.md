# Project v1 Completion & Refactoring Roadmap

This document outlines the operational roadmap and technical blueprint for finalizing **v1** of the application. The primary objectives are integrating static frontend user interfaces with backend services, restructuring project architecture for maintainability and security, enforcing request validation and rate limiting, and completing end-to-end verification and documentation.

---

## 🏗️ Detailed Breakdown of Roadmap Items

### Phase 1: Frontend Dynamic API Integration & Auth Restructuring

#### 1. Complete Ledger Page (`/ledger`)
- **Current State:** Static UI mockup for ledger entries and transaction history.
- **Goal:** Transform into a dynamic, API-driven data grid/list.
- **Key Deliverables:**
  - Connect ledger state to the backend ledger API endpoint.
  - Implement dynamic pagination, filtering (by transaction type, date range, status).
  - Add robust error boundary and empty/loading skeleton states.

#### 2. Complete Withdrawal Page & Withdrawal Actions (`/withdrawals`) — [COMPLETED]
- **Current State:** Withdrawal workflow is implemented across the backend withdrawal engine, group-admin workflow, and corresponding frontend interfaces.
- **Goal:** Enable simulated deposits and withdrawals to and from group accounts, PIN/security checks, administrative approvals, and atomic execution with financial integrity controls.
- **Completed Deliverables & Implemented Safeguards:**
  - **OWNER / TREASURER Approval & Decline Permissions:** Role checks (`role_in_group IN ('OWNER', 'TREASURER')`) strictly enforce that only authorized group administrators can approve, decline, or execute group withdrawals.
  - **Approval Threshold Enforcement:** Multi-signature requirement logic dynamically compares active approval counts against the group's `approvals_required` setting before transitioning a request status to `APPROVED`.
  - **Duplicate Approval Prevention:** Rejects repeated approval attempts by the same user on a given withdrawal request.
  - **Approval/Decline Concurrency Protection:** Explicit row-level database locking (`FOR UPDATE OF wr`) prevents race conditions during simultaneous decision actions.
  - **Terminal DECLINED Behavior:** Explicit transition to `DECLINED` captures audit logging (`declined_by`, `declined_at`, `decline_reason`) and permanently halts any subsequent approval or execution actions.
  - **Execution Restricted to APPROVED Withdrawals:** Payout execution is strictly blocked unless the withdrawal request status is explicitly `APPROVED` and unexecuted (`executed_at IS NULL`).
  - **Transaction PIN Validation:** Mandatory numeric PIN format validation (Joi schema) and cryptographic verification (`validateTransactionPin`) prior to transaction execution.
  - **Duplicate Execution Prevention:** Atomic state verification prevents an approved withdrawal request from being executed more than once.
  - **Single-Account-per-Group Enforcement:** Asserts data integrity by verifying exactly one funding account exists per group before processing ledger debits.
  - **Account-Level Locking to Prevent Overspending:** Database `FOR UPDATE` locking on the group's account row serializes execution attempts and prevents race-condition overspending across parallel operations.
  - **Sufficient Balance Validation:** Real-time balance computation and verification against `vw_group_balance` ensures available balance covers `amount_kobo` before debit insertion.
  - **Single Simulated DEBIT Ledger Entry:** Atomic insertion of a single `DEBIT` record into `ledger_entry` with unique UUID reference tracking (`WD-EXEC-{timestamp}-{uuid}`).
  - **Execution Audit Trail:** Immediate database timestamping and audit capturing (`executed_at`, `executed_by`, `reference`) via `RETURNING` clauses.
  - **Transaction Rollback Protection:** Wrapped in explicit SQL transactions (`BEGIN` / `COMMIT` / `ROLLBACK`) ensuring zero partial updates on errors or calculation discrepancies.
  - **Concurrent Competing Withdrawal Protection:** Row-level locking across withdrawal requests and group accounts prevents double-spending across overlapping execution attempts.

#### 3. Auth Folder Restructuring & Access Control Matrix
- **Goal:** Establish a modular, maintainable structure for authentication assets, state, and role-based route guards.
- **Target Structure:**
  ```text
  src/
  ├── auth/
  │   ├── components/      # Auth-specific UI (LoginForm, ProtectedRoute)
  │   ├── context/         # Auth Provider & State Context
  │   ├── hooks/           # useAuth, useSession, usePermissions
  │   ├── services/        # Auth API calls (login, logout, refresh)
  │   ├── utils/           # Token storage, decoded JWT helpers
  │   └── types/           # Auth interfaces & type definitions
  ```

- **Access Control & Route Hierarchy:**
  - **Public Routes:** Open to all unauthenticated and public users.  
    - Auth Pages (Login, Register, Forgot Password)  
    - Landing Pages & Public Marketing Pages  
  - **Authorized Group Member Routes:** Accessible only to authenticated members belonging to a group.  
    - Groups (`/groups`)  
    - Withdrawals (`/withdrawals`)  
    - Ledgers (`/ledgers`)  
    - Deposit Tracking (`/deposit/tracking`)  
  - **Group Admin Routes:** Restricted strictly to users with Group Admin privilege roles.  
    - Group Withdrawals (`/group-admin/withdrawals`)  
    - Group Deposits (`/group-admin/deposits`)  
    - Withdrawal Approvals (`/group-admin/withdrawals/approvals`)  
- When an admin tries to access a resource that they do not have access to, it redirects to the `/groups` page if their token is valid or it redirects to `/login` if the token is invalid.  
- When an authorized user tries to access an admin route or route they do not have access to, it redirects to the `/groups` page if their token is valid or redirects to `/login` if the token is invalid.  
- When an unauthorized user tries to access an authorized resource it redirects to the `/login` page.  

#### 4. Project-Wide Refactor for Auth Alignment

- **Goal:** Update all existing pages, components, and API client interceptors to conform to the new `auth/` architecture.  
- **Key Deliverables:**
  - Wrap API interceptors with automatic JWT token attachment and 401/403 refresh token flows.  
  - Update route guards (`ProtectedRoute` / middleware) across Member and Admin routes based on role permissions.  
  - Eliminate redundant state management and unify session lifecycle management.  

### Phase 2: Backend Security, Validation & Architecture Refactoring

#### 1. Build Dedicated API Validators

- **Goal:** Add input validation files and integrate with controller logic.  
- **Key Deliverables:**
  - Create standard validation schema files in `src/validators/`.  
  - Build schemas for:
    - **Ledger Queries:** Date filters, pagination offsets, limits.  
    - **Withdrawal Requests:** Amount limits, currency checking, PIN presence.  
    - **Auth Requests:** Credentials format, password strength rules.  

#### 2. Refactor Controller Files to Use Validators

- **Goal:** Clean up controller files to ensure separation of concerns—controllers handle request flow and response formatting while validation middleware validates payloads before execution.  
- **Key Deliverables:**
  - Inject validation middleware prior to executing controller actions.  
  - Streamline error handling so schema validation failures yield consistent HTTP 400 response formats:  

    JSON
    ```json
    {
      "success": false,
      "error": "ValidationError",
      "details": [
        { "field": "amount", "message": "Withdrawal amount must be greater than zero." }
      ]
    }
    ```

#### 3. Integration of Rate Limiters with APIs

- **Goal:** Safeguard the application against brute-force attacks, resource exhaustion, and Denial-of-Service (DoS) vectors.  
- **Key Deliverables:**
  - Implement targeted rate limiting middleware.  
  - Apply granular limits based on endpoint sensitivity:  
    - **Strict Rate Limits:** Withdrawal endpoints, transaction PIN confirmation, login/auth attempts (e.g., 5 attempts per minute).  
    - **Standard Rate Limits:** Ledger retrieval, general read queries (e.g., 60 requests per minute).  
  - Standardize 429 Too Many Requests response format with standard `Retry-After` headers.  

### Phase 3: General Project Quality, Security & Launch Readiness

#### 1. Page and Component Testing

- **Execution Strategy:**
  - **Unit Testing:** Validate core functions, utilities, and isolated UI components.  
  - **Integration Testing:** Test complete user flows (e.g., requesting a withdrawal, verifying API state changes in the ledger).  
  - **Edge Case Verification:** Test network latency, failed API responses, invalid form payloads, and session expiration scenarios.  

#### 2. Security Validations

- **Audit Checklist:**
  - Verification of authentication headers and token expiration handling.  
  - Sanitization of input fields to prevent Cross-Site Scripting (XSS) and SQL Injection.  
  - Enforce SSL/TLS for all API communications.  

#### 3. Product Walkthrough

- **Deliverables:**
  - Conduct an end-to-end product demonstration covering user onboarding, viewing ledger entries, executing deposits/withdrawals, and administrative/security alerts.  
  - Validate UX smoothness, loading indicators, and error feedback across mobile and desktop viewpoints.  

#### 4. Summary & Documentation

- **Deliverables:**
  - **Developer Guide:** Documentation on how to run and test v1.  
  - **Release Notes:** Concise summary of v1 features, fixed bugs, and performance baseline.  

## 🗓️ Implementation Action Matrix

| **Phase**    | **Component / Module** | **Key Task**                    | **Status / Success Criteria** |
| ------------ | ---------------------- | ------------------------------- | ----------------------------- |
| **Frontend** | `/ledger`              | Dynamic state & API integration |                               |

Pending — Paginated, filterable transaction history  

| **Frontend** | `/withdrawals` | Action handlers & completed withdrawal workflow | **COMPLETED** — PIN validation, multi-sig approvals, row-level locks, balance checks, atomic DEBIT insertion |
| ---------------------- | -------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **Frontend**           | `auth/` Structure & Access | Folder reorganization & role-based guards |                                                                                                          |

Pending — Granular access control for Public, Member, and Admin routes  

| **Backend** | Validation Layer | Dedicated validator files |   |
| ----------- | ---------------- | ------------------------- | - |

Pending — Modular schema validation firing before controllers  

| **Backend** | Controllers | Refactor payload handling |   |
| ----------- | ----------- | ------------------------- | - |

Pending — Lean controllers focused purely on business logic execution  

| **Backend** | Rate Limiting | Route limiter middleware |   |
| ----------- | ------------- | ------------------------ | - |

Pending — Enforced rate caps on sensitive & general API routes[cite: 2]

| **General** | Testing & QA | Component & flow testing |   |
| ----------- | ------------ | ------------------------ | - |

Pending — Zero critical bugs on ledger paths[cite: 2]

| **General** | Security Audit | Input, session, & authorization checks |   |
| ----------- | -------------- | -------------------------------------- | - |

Pending — Robust protection against unauthorized access & abuse[cite: 2]

| **General** | Documentation | Final v1 walkthrough & docs |   |
| ----------- | ------------- | --------------------------- | - |

In Progress — Up-to-date specs, setup guides, and walkthrough materials[cite: 2]

## 🚀 Post-v1 Backlog (v2 Scope)

The following items are deferred to **v2** to keep the initial v1 deployment lean, stable, and focused on core capabilities[cite: 2]:

1. **Double-Entry Ledger:** Transition from single-entry logs to balanced double-entry accounting architecture with debit and credit tracking[cite: 2].
2. **Third-Party Payment Integration:** Direct connection with live payment gateways and financial rails for real-world payouts and collections[cite: 2].
3. **Transaction Reconciliation & Refund Systems:** Automated handling of transaction failures, webhooks monitoring, and automated refund flows[cite: 2].
