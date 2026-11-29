# PUCIT Classroom Portal

A modern classroom and lab management platform built for PUCIT students, teachers, teaching assistants, and administrators. It replaces scattered spreadsheets, chat threads, and email chains with one clean, role-aware workspace for running classes and labs.

The portal brings together enrollment, attendance-style workflows, notices, complaints, marks, analytics, grading, and assignments — with the permissions and university email checks that a real academic workflow needs.

---

## Why this project stands out

- **Built around real academic roles** — students, teachers, teaching assistants, pending teachers, and admins each get a tailored experience.
- **Room-level permissions** — teachers and assigned TAs only manage the classrooms or labs they are responsible for.
- **End-to-end assessment flow** — create evaluation categories, enter marks, sync from Excel, calculate grades, and publish analytics.
- **Assignments with teeth** — deadlines, file rules, submissions, grading, automatic reminders, and grade synchronization all work together.
- **Verification first** — signup and recovery are protected by one-time passwords tied to official university email addresses.
- **Admin-grade controls** — maintenance mode, registration mode, user management, approvals, quotas, and repair tools are built in.
- **Production-minded** — protected routes, hashed passwords, rate limiting, validated uploads, and safe external file handling.

---

## Feature tour

| Area | What it does |
| --- | --- |
| **Accounts** | OTP signup, official email linking, fresher activation, password recovery, and secure session handling. |
| **Role workflows** | Dedicated views for students, teachers, teaching assistants, pending teachers, and admins. |
| **Classrooms** | Create and manage classes, assign staff, organize rosters, and control room-level access. |
| **Labs** | Manage lab rooms, lab batches, lab staff, lab activities, and lab-specific grading. |
| **Rosters** | Add students by roll number, batch ranges, or add/drop lists; review requests; approve in bulk; remove students. |
| **Staffing** | Assign teachers and TAs to rooms, with per-room permissions rather than broad global access. |
| **Notices** | Publish room notices with attachments so important updates stay in one place. |
| **Complaints** | Students can submit anonymous complaints; staff can review them and admins can remove them. |
| **Marks sheets** | Fast entry sheets for quizzes, assignments, presentations, projects, homework, participation, viva, labs, mids, finals, and custom activities. |
| **Excel workflows** | Import and export marks through spreadsheets for faculty who prefer working offline. |
| **Analytics** | Class and lab analytics that make performance and grade distribution easy to inspect. |
| **Grading engine** | Sessional weights, lab weights, viva adjustments, bypass rules, and GPA-style grade calculation. |
| **Assignments** | Create tasks with deadlines and file constraints, collect submissions, grade them, and extend deadlines when needed. |
| **Reminders** | Automatic due-soon emails to students who have not submitted, with duplicate-reminder protection. |
| **Attachments** | Secure cloud-backed file handling for notices, instructions, and student submissions. |
| **Admin console** | User management, pending-teacher approvals, maintenance mode, registration mode, email quota controls, and data repair tools. |

---

## How it works

```mermaid
flowchart LR
    U[Students / Teachers / TAs / Admins] --> C[React + Vite frontend]
    C --> A[Express API]
    A --> D[(MongoDB)]
    A --> M[Email delivery]
    A --> F[Cloud file storage]
    A --> S[Role and room permission checks]
```

The frontend is a responsive React application with lazy-loaded pages and protected routes. The backend is an Express API with MongoDB persistence, role guards, hashed credentials, token-based sessions, rate limiting, and controlled file uploads.

---

## Built for every role

### Students

- Join classrooms and labs using university identity details.
- View notices and marksheets for their rooms.
- Submit assignments before deadlines.
- Send anonymous complaints to room staff.
- Track performance through marks and analytics.

### Teachers and teaching assistants

- Create and manage their own classrooms or labs.
- Build rosters and review student requests.
- Publish notices and manage evaluation categories.
- Enter marks, sync spreadsheets, and inspect analytics.
- Create assignments, grade submissions, and extend deadlines.

### Administrators

- Approve or reject pending teacher accounts.
- Manage users and platform-wide settings.
- Toggle maintenance and registration modes.
- Monitor and control email usage.
- Run cleanup and data integrity utilities.

---

## Tech stack

**Frontend** — React, Vite, React Router, Axios, Tailwind CSS

**Backend** — Node.js, Express, MongoDB, Mongoose, JWT, bcrypt, Nodemailer, Cloudinary

**Practices** — protected routing, role-based authorization, room-scoped permissions, rate limiting, secure headers, server-side validation, and cloud asset cleanup.

---

## Quick start

You will need Node.js, npm, and a running MongoDB instance.

```bash
# API
cd backend
npm install
# add your local environment configuration, then start the API
npm start
```

```bash
# Client
cd frontend
npm install
# add your local environment configuration, then start the client
npm run dev
```

Secrets are intentionally not listed here. They belong only in local environment files and deployment settings, never in documentation or version control.

---

## Project layout

```text
PUCIT-Classroom-Portal/
├── backend/
│   ├── API routes and controllers
│   ├── role and room permission middleware
│   ├── MongoDB models
│   ├── grading and email utilities
│   └── maintenance scripts
└── frontend/
    ├── authentication and protected routing
    ├── dashboard and room pages
    ├── marks sheets and assignment pages
    └── reusable UI components
```

---

## Design notes

- The interface is responsive, with room pages, marks sheets, and menus adapting cleanly on smaller screens.
- Pages are lazy-loaded to keep the initial client bundle lighter.
- Sensitive actions are guarded twice: in the UI and again on the server.
- File uploads are validated server-side, and stored assets are cleaned up when linked records are removed.
- Email delivery supports both a primary transactional provider and a fallback path, with quota controls.

---

## Summary

This is not just a demo CRUD app. It is a complete academic operations portal with identity verification, role-aware dashboards, roster management, grading logic, assignment workflows, analytics, notifications, and administrative controls — designed around the way a real classroom and lab actually runs.
