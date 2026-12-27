# PUCIT Classroom Portal

**The Classroom** is a full-stack academic management platform for PUCIT students, teachers, teaching assistants, and administrators. It brings classrooms, labs, rosters, marksheets, grading, attendance, assignments, notices, feedback, notifications, analytics, and reporting into one clean, role-aware workspace.

Instead of juggling spreadsheets, chat threads, and email chains, faculty and students get one place to run the entire course workflow — from enrollment and attendance to assessment, grading, and result exports.

---

## Why this project stands out

- **Built for real academic roles** — students, teachers, teaching assistants, pending teachers, and admins each get a tailored experience.
- **Room-scoped permissions** — teachers and assigned TAs manage only the classrooms and labs they are responsible for, with admin-level oversight where needed.
- **A complete assessment engine** — configurable sessional and lab weights, viva-gated activities, referenced grading, bypass handling, absent marks, weighted percentages, and a shared grade scale.
- **Attendance that works both ways** — manual daily sheets, a full attendance history, personal student views, and optional automatic attendance synced from marks.
- **Assignments with real workflow** — deadlines, file restrictions, instructions, submissions, grading, deadline extensions, automatic reminders, and marks that sync straight into the marksheet.
- **Connected theory and labs** — link a classroom to its labroom, map categories, pair activities, and mirror marks without duplicating work.
- **Professional Excel exports** — real, formatted `.xlsx` workbooks for marksheets, result reports, rosters, and attendance, with clear handling of absent and bypassed entries.
- **Verification-first accounts** — OTP-based registration and recovery, official university email linking, and fresher activation support.
- **Admin-grade controls** — user management, teacher approvals, maintenance mode, registration controls, email quota monitoring, activity logs, and data repair utilities.
- **Production-minded foundation** — role-based authorization, hashed passwords, token sessions, rate limiting, validated uploads, cloud asset cleanup, and responsive, installable PWA support.

---

## Feature tour

| Area | What it does |
| --- | --- |
| **Accounts & access** | OTP-verified signup, login with roll number or email, password recovery, official email linking, profile management, and secure sessions. |
| **Roles & permissions** | Dedicated experiences for students, teachers, teaching assistants, pending teachers, and admins, with room-level staff access and server-side checks. |
| **Classrooms** | Create and manage classrooms, grading weights, sessional activities, sections, capacity, instructors, TAs, and room appearance. |
| **Labs** | Manage labrooms with flexible activity weights, editable total marks, lab-specific categories, lab staff, and batch rosters. |
| **Rosters** | Add students by roll number, suffix, bulk range, or add/drop lists; auto-detect matching students; bulk approve; smart reject; and remove students. |
| **Staffing** | Assign instructors and TAs to specific rooms without granting broad platform-wide access. |
| **Marksheets** | Fast entry for quizzes, assignments, presentations, projects, homework, participation, vivas, mids, finals, lab tasks, lab tests, and custom activities. |
| **Grading** | Weighted sessionals, mids, finals, lab percentages, viva multipliers, referenced grading, absent handling, bypass limits, and a single official grade scale. |
| **Attendance** | Manual daily sheets, configurable default status, full history, personal student attendance, date correction, auto-sync from marks, and exports. |
| **Assignments** | Create tasks with deadlines, instructions, allowed file types, size limits, submissions, grading, deadline extensions, and automatic reminders. |
| **Notices & feedback** | Room notice boards with attachments, anonymous complaint/feedback boxes, and result recheck requests with staff resolution workflows. |
| **Classroom ↔ lab linking** | Connect matching theory and lab rooms, map categories, pair activities, mirror marks, and disconnect without losing existing data. |
| **Notifications** | Email, in-app notification banners and inbox, and browser Web Push notifications for important course events. |
| **Analytics** | Class and lab performance insights, rankings, averages, grade points, performance tiers, category progress, and pending-grading visibility. |
| **Exports** | Styled `.xlsx` exports for activity sheets, complete marksheets, result reports, blank rosters, and attendance, with readable formatting and highlighted exceptions. |
| **Admin console** | User directory, pending-teacher approvals, activity log, registration diagnosis, maintenance and registration modes, email quota controls, and integrity tools. |

---

## Built for every role

### Students

- Activate an account with verified email and link the official university inbox.
- View enrolled classrooms and labs, notices, and course details.
- Track personal marks, solid-marks breakdowns, grades, grade points, and attendance.
- Submit assignments before the deadline and review submission status.
- Submit anonymous feedback and request a recheck on a specific result.
- Receive email, in-app, and browser notifications for important updates.
- View performance insights in a student-safe format.

### Teachers and teaching assistants

- Manage assigned classrooms and labs, including settings, activities, and grading weights.
- Build rosters using roll numbers, suffixes, ranges, add/drop lists, or auto-detection.
- Add and remove TAs, post notices, and review anonymous feedback.
- Enter and edit marks, import from spreadsheets, and export polished reports.
- Configure viva gates, referenced grading, bypass limits, and auto-bypass actions.
- Resolve recheck requests, grade assignments, extend deadlines, and manage attendance.
- Inspect analytics, pending grading, ungraded students, and performance distributions.
- Link theory and lab rooms and mirror paired activity marks.

### Administrators

- Manage users, roles, pending teacher approvals, and account cleanup.
- Monitor the activity log with role, search, date, and active-status filters.
- Toggle maintenance mode with a custom message and retry guidance.
- Control fresher registration mode and investigate registration/OTP delivery.
- Monitor and control daily email quota thresholds, provider health, and test delivery.
- Review platform analytics across users, classrooms, labs, and approvals.
- Run preview-first integrity and cleanup tools for student records.
- Oversee classroom/lab ownership and destructive actions where appropriate.

---

## What is inside the portal?

### Accounts and verification

- OTP-verified registration with temporary pending records, so incomplete signups do not create broken user accounts.
- Login using a roll number or email address, with a form that adapts to the account type.
- Forgot-password flow with verification codes and secure password reset.
- Fresher activation and official university email linking.
- Profile editing, password changes, notification preferences, and roll-number completion.
- Staff-assisted student password resets.
- Maintenance-mode access for administrators while the rest of the portal is protected.

### Classrooms and labs

- Create, configure, and remove classrooms and labrooms.
- Configure credit hours, section prefixes, capacities, instructors, placeholder faculty names, and room colours.
- Set sessional weights for classrooms and flexible percentage weights for labs.
- Configure lab total marks so percentages scale to the actual marks awarded.
- Manage per-room TAs and let admins assign instructors.
- View current marks, grade badges, pending work, and room summaries at a glance.

### Roster management

- Add individual students by roll number with lookup and confirmation.
- Add students by roll-number suffix or bulk range.
- Import add/drop/senior lists.
- Auto-detect students matching the room’s section prefix or fresher batch.
- Bulk approve suggested students and smart-reject incorrect matches.
- Remove students from a room without deleting their accounts.
- Keep regular and add/drop students clearly separated in reporting.

### Marks and grading

- Fast entry sheets for individual activities and complete marksheets.
- Support for classroom categories such as quizzes, assignments, presentations, projects, homework, class activities, class participation, vivas, special marks, mids, finals, and final projects.
- Support for lab categories including lab tasks, lab tests, lab participation, problem solving, lab behaviour, lab worksheets, troubleshooting, lab mids, lab finals, and more.
- Single-student corrections, batch saves, evaluation cancellation, ungraded lists, and pending activity tracking.
- Spreadsheet import for existing marks workflows.
- **Viva gate** — optionally multiply an activity’s score by a viva score out of 10 while retaining the raw score.
- **Referenced grading** — let one activity draw weighted contributions from other activities, including future references, with automatic recalculation when source marks change.
- **Bypass grading** — enter bypass marks using formats such as `4.5 B`, `B 4.5`, or `B`; bypassed activities keep their actual score but are excluded from totals.
- Per-category bypass limits, auto-bypass of lowest/absent evaluations, reconciliation when limits change, and clear visual indicators for bypassed work.
- Proper handling of absent marks as real zeroes, while bypassed activities are left out of both earned and possible totals.
- Shared grade scale with letter grades, grade points on a 4.00 scale, and in-progress status before exam marks exist.
- Centralized calculation so marksheets, dashboards, analytics, and exports agree.

### Attendance

- Manual daily attendance sheets for every classroom and lab.
- Choice of starting fresh sheets as all present or all absent, making exception-only marking quick.
- Full attendance history with per-student percentages and overall summaries.
- Personal attendance view and export for students.
- Edit controls that preserve the integrity of saved sheets.
- Automatic attendance sync driven by a selected weekday and activity category.
- Clear distinction between manual, automatic, and mixed attendance dates.
- Safe date correction that refuses to overwrite an existing sheet.

### Assignments

- Create assignments inside any supported classroom or lab category.
- Set title, description, total marks, deadline, allowed file types, maximum file size, and optional instruction attachments.
- Duplicate-title protection within a room/category.
- Student submission uploads with file-type and size validation, plus updates before the deadline.
- Staff grading with automatic marksheet synchronization and linked submission files.
- Ungraded/graded counts and direct jumps to marksheet views.
- Deadline extension with student notification.
- Automatic due-soon reminders for students who have not submitted, with duplicate protection.
- Cleanup of linked marks and uploaded files when an assignment is deleted.

### Notices, feedback, and rechecks

- Room-specific notice boards with up to ten attachments per notice and inline previews where supported.
- Editable and removable notices with author information and edited markers.
- Anonymous complaint/feedback boxes with per-staff unread tracking and admin-only destructive cleanup.
- Result recheck requests tied to a specific evaluation and routed to the staff member who recorded it.
- Recheck inbox with unread counts, status tracking, marks adjustments, and configurable false-alarm penalties.
- Email notifications when rechecks are resolved or deadline changes occur.

### Classroom ↔ lab linking

- Connect a classroom to its matching labroom when section prefixes align.
- Map classroom activity categories to lab categories.
- Pair individual activities so marks can be mirrored between theory and practical records.
- Handle renaming conflicts cleanly when paired activities are updated.
- Disconnect or unpair without deleting existing marks.

### Notifications and PWA experience

- In-app notification inbox with read/unread state and mark-all-read.
- Animated in-app banners for new notifications while the portal is open.
- Browser Web Push notifications with per-device subscriptions, repair, unsubscribe, and admin test delivery.
- Installable PWA with standalone display, app icons, and a push-only service worker.
- Email notifications with quota-aware delivery and fallback provider support.

### Analytics and reporting

- Class rankings, averages, grade-point averages, performance tiers, and category-level progress.
- Lab-weighted percentages, student breakdowns, and progress tracking.
- Pending grading and unassigned-student checks.
- Minimum/average/maximum range views for quick performance inspection.
- Student-safe analytics views that avoid exposing staff-only ranking data.
- Real `.xlsx` exports with styled headers, wider roll-number columns, merged student-name cells, highlighted absent and bypassed entries, legends, and readable row heights.
- Export coverage for individual activity sheets, complete marksheets, classroom/lab result reports, blank rosters, and attendance sheets.

### Administration

- Role-based user directory with search, assignment filters, profile details, and safe deletion.
- Pending teacher review, approval, and rejection.
- Activity log with last-active timestamps, active-now status, and role/search/date filtering.
- Registration lookup for diagnosing account or OTP delivery issues.
- Maintenance mode with a custom public message and retry-after guidance.
- Fresher registration toggle.
- Email quota dashboard with daily cap, warnings, OTP reserve, pause state, reset, provider status, and test email.
- Preview-first student record integrity tools and cleanup of stale unverified registrations.

---

## Tech stack

**Frontend**

- React
- Vite
- React Router
- Axios
- Tailwind CSS
- Heroicons

**Backend**

- Node.js
- Express
- MongoDB with Mongoose
- JWT authentication
- bcrypt password hashing
- Nodemailer / email provider APIs
- Cloudinary file storage
- Web Push
- Dependency-free Excel workbook generation

**Engineering practices**

- Protected routing and role-based authorization
- Room-scoped permission checks
- Server-side validation and secure uploads
- Rate limiting and security headers
- Token invalidation after password changes
- Maintenance-mode middleware
- Cloud asset cleanup
- Centralized grading calculations
- Responsive and mobile-first UI
- Lazy-loaded pages and skeleton loading states

---

## Architecture overview

```mermaid
flowchart LR
    U[Students / Teachers / TAs / Admins] --> C[Responsive React Client]
    C --> A[Express API]
    A --> D[(MongoDB)]
    A --> M[Email Delivery]
    A --> F[Cloud File Storage]
    A --> P[Web Push]
    A --> S[Role & Room Permission Checks]
```

The frontend is a responsive React application with protected routes, lazy-loaded pages, reusable components, and local caching for a fast experience.

The backend is an Express API supported by MongoDB, with authentication, role and room permissions, grading services, attendance workflows, assignment handling, notification delivery, spreadsheet generation, and administrative controls.

---

## Getting started

### Prerequisites

- Node.js and npm
- A running MongoDB instance
- Configured email delivery for OTP and notification features
- Cloud file storage configuration for uploads and attachments
- Web Push keys if browser notifications are required

### Run locally

Start the API:

```bash
cd backend
npm install
# configure local environment variables
npm start
```

Start the client in a separate terminal:

```bash
cd frontend
npm install
# configure local environment variables
npm run dev
```

Build the frontend for production:

```bash
cd frontend
npm run build
```

### Environment and secrets

Keep all credentials and service configuration in local environment files or your deployment secret manager. Do not commit environment files, database credentials, email provider keys, storage secrets, push keys, or private configuration values to the repository or documentation.

---

## Project structure

```text
.
├── backend/          API, authentication, models, controllers, middleware, services, and utilities
└── frontend/         React client, pages, components, contexts, API client, and export utilities
```

---

## Design principles

- **Clarity over clutter** — important actions, marks, notices, and deadlines stay easy to find on both desktop and mobile.
- **Consistency by construction** — shared grading, sorting, and export utilities prevent different screens from showing different answers.
- **Safe by default** — sensitive operations are guarded in both the interface and the API.
- **Useful edge-case handling** — ungraded versus absent versus bypassed work, locked attendance, quota limits, duplicate reminders, linked-room conflicts, and preview-first repairs are all handled explicitly.
- **Built to be maintained** — reusable components, centralized calculations, and clear separation between presentation, API logic, persistence, and utilities.

---

## Summary

This is not just a marksheet tool or a simple CRUD app. It is a complete academic operations platform with verified accounts, role-aware dashboards, roster and staffing workflows, flexible grading, linked theory/lab rooms, attendance, assignments, notifications, polished exports, analytics, and administrator controls — designed around how a real classroom and lab actually run.
