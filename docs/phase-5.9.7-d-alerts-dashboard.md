# Phase 5.9.7.D — Alerts dashboard and notification bell

`/dashboard/alerts` uses the authenticated dashboard shell and is available
from the sidebar, command search, and topbar bell. The page provides six
overview counts, scoped incident filters, cursor-paginated incidents and rules,
incident details and event history, and a confirmed acknowledgement action.
The resolved state filter opens incident history. Rules are read-only.

The overview uses two columns at narrow widths, with additional columns when
space permits. Mobile filters collapse behind a labeled control. Incidents
appear as cards below 1024 px and as a table on larger screens. The shared
theme, keyboard-accessible menus and dialogs, and focus styles apply to both
layouts. The incident and rule dialogs can scroll independently on mobile.

## API and authorization

The frontend uses credentialed `apiFetch` calls and validates responses before
rendering. It consumes the following endpoints under `/api/v1/alerts` for the
active workspace or `/api/v1/alerts/platform` for platform scope.

| Method | Path | Used by |
| --- | --- | --- |
| GET | `/overview` | Overview cards, scope access check, bell count |
| GET | `/incidents` | Incident list and bell preview |
| GET | `/incidents/:id` | Incident details |
| GET | `/incidents/:id/events` | Paginated event timeline |
| POST | `/incidents/:id/acknowledge` | Confirmed acknowledgement |
| GET | `/rules` | Read-only rule list |
| GET | `/rules/:id` | Rule details |

The project and deployment pickers reuse the dashboard's project and deployment
queries. Dates filter observations from the start date through the exclusive
end date at UTC midnight. Detail and history use the alert API independently of
the current deployment list, so a deleted deployment can still have accessible
incident history. The detail view shows the saved association IDs when present.

Workspace access comes from the current dashboard session and membership.
The page offers acknowledgement to owners and admins in workspace scope.
Selecting platform scope calls the platform overview to establish explicit
operator access, independently of any workspace role. The API verifies
authorization and CSRF on writes. A successful acknowledgement or
`409 ALERT_RESOLVED` invalidates the scoped overview, lists, bell queries,
incident detail, and timeline. A conflict displays the resolved state and
never displays a success message. Acknowledgement records a shared incident
state while the underlying condition remains independently evaluated.

## Polling, cache, and bell semantics

TanStack Query keys include the account, active workspace, scope, filters,
resource IDs, and cursor as applicable. Dashboard workspace switches pause
alert requests and prevent an in-flight response from the previous workspace
from being used. The page resets filters and cursors on scope and workspace
changes. The overview and first incident page poll at 45 seconds while visible
and refresh on focus. Failed requests back off within a bounded range.
Authorization or disabled responses suppress polling for the affected scope.
The user can explicitly retry the scope access check.

The bell uses the same unfiltered overview key as the page when both are on the
same scope. Its badge is the sum of active and acknowledged incidents. With
the menu open, up to five items from each unresolved state are fetched and
merged into a preview of at most five distinct incidents. The link to each
incident carries the selected workspace and scope. The count represents
unresolved incidents. No per-user notification state is stored.

Disabled, unavailable, denied, expired, invalid, missing, and rate-limited
responses use explicit UI states. Counts are shown only after a successful
overview response. A disabled response stops requests for dependent data.

## Validation

Run the following from `apps/web` unless otherwise noted.

- `node --import tsx --test test/alerts.test.ts test/*monitoring*.test.ts test/automatic-recovery-dashboard.test.tsx` passed 19 tests, including 9 alert tests. These cover response validation, scopes and cache keys, cursors, terminal and transient errors, acknowledgement requests and conflicts, unresolved count semantics, and rule, date, and unit formatting.
- `node ../../node_modules/typescript/bin/tsc --noEmit --incremental false` passed.
- Scoped ESLint passed for the page, dashboard, dialogs, query and model
  modules, bell, sidebar, topbar, provider, and alert test.
- `npm run build -w web` from the repository root passed and emitted
  `/dashboard/alerts`.

Automated agent-browser checks used isolated, browser-only API fixtures on
the existing development server. Checks covered mobile cards and the desktop
table at 375, 390, 768, 1024, and 1440 px with no horizontal page overflow.
They also covered mobile filter expansion, combined incident filters, cursor traversal, rule details,
scope denial and explicit platform access, workspace switching, bell previews,
and acknowledgement success and conflict. Disabled, unavailable, and expired
responses rendered in both the page and bell without fabricated counts or
dependent alert requests. A separate visual review checked the mobile menu
and dashboard in light and dark themes.

## Limits and activation

The deployment selector uses the first 100 deployments from the existing
project endpoint. Archived resource IDs remain visible in incident details.
Live end-to-end activation requires the alert migrations and a separate,
approved rollout of alert persistence and the API. Alert evaluation would
then need approval to generate live incident data. This phase did not change
backend flags, apply migrations, restart backend services, or enable automatic
recovery.
