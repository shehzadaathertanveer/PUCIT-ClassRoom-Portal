# PU Classroom Web App

A full-stack classroom and lab management portal for PUCIT students, teachers, teaching assistants, and admins. The app centralizes rosters, notices, complaints, marks/grades, and assignments in one place, with role-based access and official university email verification.

## Features

- **Authentication & verification** — OTP-based signup and password recovery, official `rollNo@pucit.edu.pk` email linking, fresher roll-number activation, and JWT sessions with password-change invalidation.
- **Roles & permissions** — `STUDENT`, `TEACHER`, `TA`, `PENDING_TEACHER`, and `ADMIN`, including room-specific staff permissions for teachers and TAs.
- **Classrooms & labs** — create and manage rooms, build rosters by roll number/roll-number suffix/bulk ranges/add-drop lists, auto-detect available students, bulk-approve or smart-reject students, and assign teachers/TAs.
- **Notices & complaints** — notices with Cloudinary attachments and anonymous complaints visible to room staff, with admin-only deletion.
- **Marks & analytics** — marks entry sheets for many activities (quizzes, assignments, presentations, projects, homework, participation, viva, labs, mids, finals, final project, custom categories), Excel sync/export, student marksheets, and class/lab analytics.
- **Grading engine** — GPA/grade calculation, sessional and lab weighting, viva multipliers, and server-enforced per-category bypass limits.
- **Assignments** — create assignments with deadlines, file type/size limits, and instruction files; students submit files through Cloudinary; staff grade submissions and grades sync into marks; automatic due-soon email reminders.
- **Admin controls** — user management, pending-teacher approval, maintenance and registration mode toggles, daily email quota management, registration lookup/cleanup, and data repair scripts.

## Tech Stack

**Frontend** — React 19, Vite 8, React Router 7, Axios, Tailwind CSS 4, Heroicons, Oxlint.

**Backend** — Node.js, Express 5, MongoDB with Mongoose 9, JWT, bcryptjs, Multer, Nodemailer (Brevo + Gmail SMTP fallback), Cloudinary, Helmet, express-rate-limit.

## Project Structure

```text
PU_ClassRoom_Web_App/
├── backend/
│   ├── app.js                 # Express app, middleware, route mounting, error handling
│   ├── index.js               # Server entry point and assignment reminder scheduler
│   ├── config/                # DB connection and environment config
│   ├── controller/            # Route controllers
│   ├── middleware/            # Auth and role guards
│   ├── models/                # Mongoose schemas
│   ├── routes/                # API route definitions
│   ├── scripts/               # Data backfill utilities
│   └── utils/                 # Email, grading, Cloudinary, CSV helpers
└── frontend/
    ├── src/
    │   ├── api/               # Axios client and auth header handling
    │   ├── components/        # Reusable UI components
    │   ├── context/           # Auth context
    │   ├── pages/             # Dashboard, room details, marks sheets, auth pages
    │   └── utils/             # Frontend helpers
    └── vercel.json            # SPA rewrite config for Vercel
```

## Getting Started

Prerequisites: Node.js, npm, and a MongoDB connection string.

### Backend

```bash
cd backend
npm install
```

Create `backend/config/config.env`:

```env
PORT=5000
NODE_ENV=development
CLIENT_URL=http://localhost:5173
MONGO_URI=your_mongodb_connection_string
JWT_SECRET=your_jwt_secret
JWT_EXPIRES_IN=7d
EMAIL_USER=your_email
EMAIL_PASS=your_email_password
CURRENT_FRESHER_YEAR=26
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
EMAIL_QUOTA_RESET_TIME=00:00
EMAIL_QUOTA_RESET_TIMEZONE=Asia/Karachi
EMAIL_HARD_CAP=200
EMAIL_DAILY_QUOTA=150
BREVO_API_KEY=your_brevo_api_key
```

Run the API:

```bash
npm start
# or: node index.js
```

The server listens on port `5000` by default. Health check: `GET /api/health`.

### Frontend

```bash
cd frontend
npm install
```

Create `frontend/.env`:

```env
VITE_API_BASE_URL=http://localhost:5000/api/v1
VITE_FRESHER_BATCH=f26
VITE_CLOUDINARY_CLOUD_NAME=your_cloud_name
VITE_CLOUDINARY_UPLOAD_PRESET=your_upload_preset
```

Run the client:

```bash
npm run dev
```

Open `http://localhost:5173`.

## Scripts

| Location | Command | Description |
| --- | --- | --- |
| `backend` | `npm start` | Start the API with nodemon |
| `frontend` | `npm run dev` | Start the Vite dev server |
| `frontend` | `npm run build` | Production build |
| `frontend` | `npm run preview` | Preview the production build |
| `frontend` | `npm run lint` | Run Oxlint |

Optional data repair scripts (run from `backend`, report-only unless `--apply` is passed):

```bash
node scripts/backfillVivaGateDefault.js --apply
node scripts/backfillLabMarkGradedState.js --apply
```

## API Overview

All v1 routes are prefixed with `/api/v1` (legacy unversioned aliases are also mounted):

- `/auth` — signup, OTP verification, login, password recovery, profile, admin controls
- `/classrooms` — classroom CRUD, rosters, staff, notices, complaints, evaluation items, Excel sync
- `/marks` and `/classroommarks` — marks sheets, analytics, batch updates, bypass limits
- `/labrooms` — lab CRUD, rosters, staff, notices, complaints, Excel import/export
- `/labmarks` — lab marks sheets, analytics, batch updates, bypass limits
- `/assignments` — creation, submission, grading, deadline extension, reminders

API responses are JSON and authenticated endpoints expect `Authorization: Bearer <token>`.

## Deployment Notes

- Set `CLIENT_URL` to the deployed frontend origin (multiple origins can be comma-separated).
- The frontend uses `BrowserRouter`; `frontend/vercel.json` rewrites all routes to `/index.html` for Vercel hosting.
- Keep `.env` files out of version control; all secrets are read from environment variables at runtime.
