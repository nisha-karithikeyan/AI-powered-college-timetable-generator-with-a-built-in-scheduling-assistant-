<div align="center">

# Schedular

### AI-powered college timetable generator with a built-in scheduling assistant

Set up your department once, let teachers pick their subjects, and Schedular builds one **clash-free weekly timetable for every semester** — then independently re-checks it and prints it in your department's own format.

Built for the **Department of Artificial Intelligence & Data Science, Panimalar Engineering College, Chennai.**

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)
![Python](https://img.shields.io/badge/OR--Tools-Python-3776AB?logo=python&logoColor=white)
![Capacitor](https://img.shields.io/badge/Capacitor-Android-119EFF?logo=capacitor&logoColor=white)

</div>

---

## Overview

Schedular turns a messy, manual, error-prone job — building a department's weekly timetable — into a few guided screens.

1. **The HOD** sets up sections, syllabus and lab rooms, and adds teachers (by hand or Excel import).
2. **Teachers** sign in and choose the subjects they'd like to take.
3. **The HOD** accepts preferences and assigns the workload.
4. **Schedular** generates a clash-free timetable for every ready semester in one run, re-checks it with an independent validator, and exports class, teacher, lab-room and master timetables as PDF.

A built-in **AI assistant** (Google Gemini, with a Groq fallback) answers questions about the data and drafts emails. Reports, email, and WhatsApp-style chat are built in — and it all works on a phone.

> **If no valid timetable exists, Schedular tells you exactly why instead of faking one.**

---

## Screenshots

### Syllabus setup with live weekly-period validation
The HOD enters each semester's subjects, credits and lab rooms. A live bar shows whether the weekly periods add up to the target — green when the semester is balanced.

![Syllabus setup — balanced semester](docs/screenshots/syllabus-balanced.png)

### Instant feedback when a semester is short
When theory + lab periods don't reach the weekly target, Schedular flags it immediately (`3 SHORT (37/40)`) so gaps are caught before generation.

![Syllabus setup — short semester](docs/screenshots/syllabus-short.png)

### Flexible per-semester rules (e.g. project semesters)
Semesters with special rules — like a final project semester taught only Mon–Tue — are configured the same way, with their own targets.

![Syllabus setup — project semester](docs/screenshots/syllabus-project-sem.png)

> More screens (dashboard, generated timetables, the AI assistant, reports and chat) can be added here — run the app locally with the quick-start below to capture them.

---

## Features

| For the HOD | For teachers |
|---|---|
| Set up sections (with **class strength**), syllabus, and lab rooms (with **seats** — a room must hold the class) | Sign in; change or reset the password via an emailed code |
| Add teachers by hand or **Excel import** (*Add* keeps your data, *Reset* replaces it) | Choose preferred subjects (limited by experience and by how many teachers each subject needs) |
| **Fixed periods** for teachers shared with another department, with an optional weekly maximum | Record **past results** for the last two semesters (subject, sections, pass %) and add a profile photo |
| **Assign teachers** in two tabs — accept preferences, then assign workload — with auto-fill and a workload overview | See a personal timetable and **download it as PDF** |
| Generate timetables for all ready semesters in **one run** | **Send leave letters**, name colleagues who agreed, and see substitution classes on the dashboard |
| Download class, lab-room, teacher, and **master** timetables plus the **faculty workload** sheet (PDF) | Chat with the HOD |
| Reports: staffing, subject needs, per-teacher workload, results, timetable analysis | Ask the **AI assistant** about their own data |
| Email teachers (**AI-drafted**), issue or reset logins, chat with anyone, mark the AHOD | |

### Hard rules the timetable never breaks

- No teacher, lab, or section is ever in two places at once.
- Labs run as whole blocks (2–3 periods) and never cross a tea or lunch break.
- A subject is capped per day; a teacher takes the theory and lab of a class together.
- A teacher with fixed periods is placed **only** inside them.
- Every generated timetable is re-checked by a **separate validator** before it's accepted.

---

## Tech stack

| Layer | Technology |
|---|---|
| **Frontend** | React + Vite + TypeScript, Tailwind-style CSS, Lucide icons |
| **Mobile** | Capacitor (Android), local notifications |
| **Backend** | Node.js + Express + TypeScript, Zod validation |
| **Timetable engine** | Google OR-Tools (CP-SAT) in Python, plus a TypeScript solver pipeline and an independent validator |
| **AI assistant** | Google Gemini (primary) with a Groq / Qwen fallback, tool-calling support |
| **Storage** | Single JSON file locally; PostgreSQL (Neon) in the cloud |
| **Exports** | PDF timetables & workload (pdfkit), Excel import/export (exceljs / xlsx), DOCX |
| **Email** | Nodemailer (Gmail App Password) |

---

## Quick start (one computer)

You need **Node.js 18 or newer**, **Python 3** (for the OR-Tools solver), and a modern browser.

```bash
# 0. Clone the repository
git clone https://github.com/nisha-karithikeyan/AI-powered-college-timetable-generator-with-a-built-in-scheduling-assistant-.git
cd AI-powered-college-timetable-generator-with-a-built-in-scheduling-assistant-

# 1. Backend  →  http://localhost:8090
cd SCEDULAR-BACKEND
npm install
pip install -r requirements.txt     # OR-Tools solver
cp .env.example .env                 # then edit .env (see Configuration below)
npm run dev

# 2. Frontend  →  http://localhost:8443   (in a second terminal)
cd SCEDULAR-FRONTEND
npm install
npm run dev
```

Open <http://localhost:8443> and sign in as **`FAC-001`** (the HOD). On first start the app creates a sample department; set `SCEDULAR_START_BLANK=true` in `.env` before the first start for an empty one.

Teachers get their login from the HOD (Teachers page → create logins, or Settings → Import → Teachers).

---

## Configuration

Set these in `SCEDULAR-BACKEND/.env` (all options are documented in `.env.example`):

| Setting | Needed for |
|---|---|
| `SMTP_USER`, `SMTP_PASS` | Email — a Gmail address and its 16-character **App Password**. Without them, mail is off. |
| `GROQ_API_KEY` / `GEMINI_API_KEY` | The AI assistant and AI-drafted emails. Without them, AI features are off. |
| `SCEDULAR_MASTER_PASSWORD` | First-login password for accounts with no personal password yet. **Change it in production.** |
| `STORAGE` + `DATABASE_URL` | `auto` (default) stores everything in one local file; on the cloud it uses the PostgreSQL link in `DATABASE_URL`. |

> **Never commit `.env`** — it is git-ignored.

---

## How data is stored

- **Local mode (default):** one JSON file, `SCEDULAR-BACKEND/data/scedular_local_db.json`. Back it up by copying it.
- **Cloud mode:** the same data as one **versioned JSON document** in PostgreSQL (table `app_state`), with profile photos in `faculty_photos`. Concurrent saves are detected — the second save is refused with a clear message and never overwrites the first.
- The data file holds **real names, emails, and password hashes**. It is git-ignored; never share or upload it.

---

## Project layout

```
.
├── docs/screenshots/            images used in this README
├── SCEDULAR-BACKEND/            Node + Express + TypeScript
│   ├── api/ + vercel.json       Vercel entry for the API
│   ├── src/solver/              the timetable engine and its independent validator
│   ├── src/solver_py/           Python OR-Tools (CP-SAT) solver
│   ├── src/routes/              the API (all of it requires sign-in)
│   ├── src/db/                  storage (file / PostgreSQL) and data access
│   ├── src/export/              PDF timetables, workload PDF, preferences Excel
│   ├── src/import/              Excel import (sections, syllabus, teachers)
│   ├── src/mail/ · src/ai/      email and the AI assistant
│   └── tests/                   automated tests (+ a scrubbed sample department)
└── SCEDULAR-FRONTEND/           React + Vite (works on phones via Capacitor)
```

---

## Tests

```bash
cd SCEDULAR-BACKEND
npm test             # runs the suite against a frozen, scrubbed sample — never your real data
npx tsc --noEmit     # type-check (run in SCEDULAR-FRONTEND too)
```

Tests run on a scrubbed sample database and on an in-memory PostgreSQL (`pg-mem`), so cloud mode is covered too. They never touch real data or send real mail.

---

## Deployment

Deploy as **two Vercel projects from the same repository**:

- **API** — Root Directory `SCEDULAR-BACKEND`, with a PostgreSQL connection string (e.g. a free Neon database) in `DATABASE_URL`.
- **Website** — Root Directory `SCEDULAR-FRONTEND`, with `VITE_API_URL` pointing to the API.

---

## Security

Every API call except sign-in, "forgot password", and the health check requires a valid session. Changing department data is HOD-only; teachers cannot see each other's email or phone. Passwords are stored as **bcrypt hashes**, sign-in attempts are rate-limited, and the AI assistant never sends email by itself (the HOD presses Send). Chat messages are plain text and deleted after 30 days.

---

## Credits

Developed by **KERNUL TECH** for the Department of AI & DS, Panimalar Engineering College.

- **Srinivash Karthikeyan** — lead system architect and developer, B.Tech AI & DS
- **Prof. Suganya Devi J** — faculty advisor and academic domain expert

© Panimalar Engineering College. All rights reserved.
