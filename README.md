# PU Classroom Web App

A classroom and lab management portal for PUCIT students, teachers, teaching assistants, and admins. It brings rosters, notices, complaints, marks, grades, and assignments into a single role-based web application.

## Features

- **Accounts and verification** — students sign in with roll numbers, staff use email, and accounts are activated through one-time passwords linked to official university email addresses.
- **Role-based access** — separate experiences for students, teachers, teaching assistants, pending teachers, and admins, with room-level permissions for teaching staff.
- **Classrooms and labs** — teachers can create rooms, manage rosters, add students by roll number or batch ranges, review join requests, and assign teachers and teaching assistants.
- **Notices and complaints** — staff can publish notices with attachments, and students can send anonymous complaints that room staff can review.
- **Marks and analytics** — marks sheets for quizzes, assignments, presentations, projects, homework, participation, viva, labs, midterms, finals, and custom activities, plus Excel-based import/export and analytics.
- **Grading** — grade and GPA calculation with sessional/lab weightings, viva adjustments, and configurable bypass limits.
- **Assignments** — teachers create assignments with deadlines and file rules, students submit work online, staff grade submissions, and automatic deadline reminders are sent by email.
- **Admin controls** — manage users, approve pending teachers, toggle maintenance and registration modes, control email quotas, and run data repair utilities.

## Tech Stack

- **Frontend:** React, Vite, React Router, Axios, Tailwind CSS
- **Backend:** Node.js, Express, MongoDB, JWT, Nodemailer, Cloudinary
