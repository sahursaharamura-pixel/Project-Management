# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Two audiences matter equally:

- **Department staff (data entry):** officers in member units of EVNGENCO2 (currently Ban KHCN&CĐS and Thác Mơ) who regularly update project progress, work items (hạng mục), status reports (tình hình) and attached documents.
- **Leaders (view-only):** management accounts that only view the dashboard and reports to see which projects are on track or late; every data-entry control is hidden for them.

Administrators manage users and can switch between sites.

## Product Purpose

"Theo dõi Tiến độ Dự án" replaces scattered Excel files, email and paper with a single place for project progress. Success means all three of:

1. Progress is centralised: a leader can see which projects are late without asking each person.
2. Reminders (email/Outlook, Zalo planned) keep work items from going overdue.
3. Periodic reports for higher levels come out of the system with no manual compiling.

## Positioning

An internal tool built for EVNGENCO2's own organisational structure: sign-in through the EVN identity system (SmartEVN / SSO via myapps.evngenco2.vn), and each unit's data is separated by site based on the unit ID returned at sign-in.

## Operating Context

- Used mainly on office PCs and meeting-room screens; phone use is rare.
- Deployed on internal IIS (iisnode) with MySQL; it may run with no Internet access, so assets (fonts, images) are self-hosted.
- Pages: dashboard, data entry, history, KHCN, SXKD, user management, report page (report.html).

## Capabilities and Constraints

- Roles: admin, user, and leader (view-only via `body.no-nhap-lieu`).
- Multiple sites in one server/DB, separated by the `site` column; adding a unit = adding an entry to `SITES`.
- Overdue status rules (`services/status.rules.js`), scheduled reminders (`jobs/reminderJob.js`).
- EVN accounts belonging to an undeclared unit are blocked at sign-in.
- Vietnamese interface, Be Vietnam Pro font self-hosted.

## Brand Commitments

Must stay consistent with EVN corporate identity: logo (`public/logo.png`), EVN blue, and correct official unit names (e.g. "Ban KHCN&CĐS", "Thác Mơ").

## Evidence on Hand

- Real sample data: `data/khcn-data.json`, `data/sxkd-data.json`, `db/local-sample.sql`.
- Development plans: `huong-phat-trien/` (reminder email, Outlook, Zalo, DB rollout).
- No testimonials or usage metrics yet; do not fabricate them.

## Product Principles

1. Leaders see the risk (what is late, what is about to be late) at a glance, with no clicking around to find it.
2. Data entry must be fast enough that staff do not go back to Excel.
3. One source of truth: reports and reminders come from the same data people enter.
4. Respect the organisational structure: right unit, right data, right permissions.
