<div align="center">

![CSK Electronics Banner](screenshots/banner.png)

# CSK Electronics — TV Repair & Service Management System

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Express.js](https://img.shields.io/badge/Express.js-4.19-000000?style=flat-square&logo=express&logoColor=white)](https://expressjs.com/)
[![Nodemailer](https://img.shields.io/badge/Nodemailer-9.0-22B573?style=flat-square)](https://nodemailer.com/)
[![Firebase](https://img.shields.io/badge/Firebase-Auth-FFCA28?style=flat-square&logo=firebase&logoColor=black)](https://firebase.google.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

> A full-stack Single Page Application (SPA) built to digitize and manage the complete TV repair service lifecycle — from real-time email OTP onboarding and complaint registration to technician dispatch, cost estimate approval, digital signature invoicing, and automated role-based email notifications.

</div>

---

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [Key Features](#2-key-features)
3. [Technology Stack](#3-technology-stack)
4. [System Architecture](#4-system-architecture)
5. [Project Folder Structure](#5-project-folder-structure)
6. [Prerequisites & Dependencies](#6-prerequisites--dependencies)
7. [Installation Instructions](#7-installation-instructions)
8. [Environment Variable Configuration](#8-environment-variable-configuration)
9. [Frontend Setup & Execution](#9-frontend-setup--execution)
10. [Backend Setup & Execution](#10-backend-setup--execution)
11. [Database Configuration](#11-database-configuration)
12. [Email & Real-Time OTP Configuration](#12-email--real-time-otp-configuration)
13. [API Documentation & Endpoints](#13-api-documentation--endpoints)
14. [Authentication & Role-Based Access](#14-authentication--role-based-access)
15. [Running the Application Locally](#15-running-the-application-locally)
16. [Testing Instructions](#16-testing-instructions)
17. [Application Screenshots](#17-application-screenshots)
18. [Deployment Instructions](#18-deployment-instructions)
19. [Troubleshooting & Common Issues](#19-troubleshooting--common-issues)

---

## 1. Project Overview

**CSK Electronics Services** is an independent multi-brand TV repair service management platform supporting all major television brands (Samsung, Sony, LG, Panasonic, TCL, Hisense, Philips, Vu, OnePlus, Mi/Xiaomi). It connects **Customers**, **Technicians**, and **Administrators** in a single real-time web portal backed by Server-Sent Events (SSE), cryptographic Email OTP verification, atomic JSON persistence, PDF invoice generation, and automated SMTP email alerts.

---

## 2. Key Features

- **Real-Time Email OTP Authentication**
  - Cryptographically generated 6-digit OTPs (`crypto.randomInt`) hashed via HMAC-SHA256 on the backend.
  - Real-time delivery over SMTP for **Account Registration**, **Passwordless Email OTP Login**, and **Password Reset**.
  - Strict manual user entry (no auto-filled or simulated OTPs), 10-minute expiration, 30-second resend cooldown, 5-attempt lockout, and single-use invalidation.
- **Role-Based Automated Email Notifications**
  - Automated backend-triggered emails for **Customer**, **Technician**, and **Admin** on complaint registration, technician assignment/reassignment, estimate submission, customer approval/rejection, repair completion (with PDF invoice attachment), digital invoice signing, manual admin status updates, and request closure.
  - Per-event recipient deduplication and full delivery status logging (`sent` / `failed`) viewable in the Admin **Email Logs** panel.
- **Permanent User Management & Referential Consistency**
  - Admin user deletion permanently removes the user from disk/Firebase, cleans OTP tokens, resets active technician assignments back to `New`, preserves historical snapshots on closed invoices, and cascades cleanup for removed customers.
  - Live token/session validation (`/api/auth/me`) and SSE `USER_DELETED` events immediately revoke deleted users' access across refreshes.
- **Interactive Repair Lifecycle & Digital Invoicing**
  - 6-stage visual progress timeline, live SSE dashboard updates, HTML5 Canvas digital signature pad, CSK Authorized stamp, and server-side Tax Invoice PDF generation via PDFKit.
- **Responsive Modern UI/UX**
  - Light/Dark theme switcher, glassmorphic cards, search & status/role filters, table pagination, loading spinners, confirmation dialogs, and empty states across desktop, tablet, and mobile viewports.

---

## 3. Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | HTML5, CSS3 (Custom Properties, Responsive Grid/Flex), Modular Vanilla JS, Font Awesome 6, HTML5 Canvas API, Server-Sent Events (`EventSource`) |
| **Backend** | Node.js 18+, Express.js 4.19, `bcryptjs`, `jsonwebtoken`, `nodemailer`, `pdfkit`, `cors` |
| **Database** | Atomic JSON flat-file persistence (`db.json` with temp-file + rename writes, optional `PERSISTENT_DIR` / `CLOUD_DB_URL`) |
| **Identity (Optional)** | Firebase Admin SDK + Firebase Auth Client SDK (optional alongside local JWT + Email OTP) |
| **Testing** | Node.js built-in test runner (`node --test`) |

---

## 4. System Architecture

```text
┌───────────────────────────┐    REST API + SSE     ┌─────────────────────────────────┐
│     Browser SPA Client    │ ◄───────────────────► │        Express.js Server        │
│                           │                       │                                 │
│  public/index.html        │                       │  src/routes/* -> controllers/*  │
│  public/css/styles.css    │                       │  src/middleware/auth.js (JWT)   │
│  public/js/*.js           │                       │  src/services/otpService.js     │
│  (Auth, Admin, Tech, Cust)│                       │  src/services/emailService.js   │
└───────────────────────────┘                       │  src/services/notificationSvc   │
                                                    └───────────────┬─────────────────┘
                                                                    │
                                           ┌────────────────────────┼────────────────────────┐
                                           ▼                        ▼                        ▼
                                  ┌─────────────────┐      ┌─────────────────┐      ┌─────────────────┐
                                  │   db.json       │      │   SMTP Server   │      │ Firebase Auth   │
                                  │ (Atomic Disk DB)│      │  (Nodemailer)   │      │   (Optional)    │
                                  └─────────────────┘      └─────────────────┘      └─────────────────┘
```

---

## 5. Project Folder Structure

```text
csk/
├── api/
│   └── index.js                      # Vercel serverless entry point
├── public/
│   ├── assets/
│   │   └── logo.png                  # Brand transition logo
│   ├── css/
│   │   └── styles.css                # Complete responsive design system & themes
│   ├── js/
│   │   ├── config.js                 # App state, HTML escaping, date & validation utils
│   │   ├── ui.js                     # Modals, toasts, loading buttons, pagination, theme
│   │   ├── api.js                    # No-store fetch wrapper, Firebase init, SSE client
│   │   ├── auth.js                   # Login, Email OTP login, Register OTP, Reset OTP
│   │   ├── admin.js                  # Dashboard stats, users, requests, SMTP, logs
│   │   ├── technician.js             # Assigned jobs, estimate & invoice modals
│   │   ├── customer.js               # Tracker, complaints, digital signature, print
│   │   └── main.js                   # Bootstrap, /api/auth/me check, routing
│   └── index.html                    # SPA HTML shell
├── screenshots/                      # Application screenshots & diagrams
├── src/
│   ├── config/
│   │   ├── env.js                    # .env loader, ports, OTP & SMTP env defaults
│   │   └── firebase.js               # Optional Firebase Admin/Client initialization
│   ├── controllers/
│   │   ├── authController.js
│   │   ├── adminController.js
│   │   ├── customerController.js
│   │   ├── technicianController.js
│   │   └── requestController.js
│   ├── db/
│   │   └── database.js               # Atomic JSON persistence, queue & schema self-heal
│   ├── middleware/
│   │   ├── auth.js                   # Live-DB JWT/Firebase token verification & RBAC
│   │   └── errorHandler.js           # Async wrapper & unified JSON error responses
│   ├── routes/
│   │   ├── authRoutes.js
│   │   ├── adminRoutes.js
│   │   ├── customerRoutes.js
│   │   ├── technicianRoutes.js
│   │   └── requestRoutes.js
│   ├── services/
│   │   ├── otpService.js             # Secure OTP generation, HMAC hashing, expiry, limits
│   │   ├── emailService.js           # Nodemailer SMTP, PDFKit invoices, emailLogs
│   │   └── notificationService.js    # Role-based automated email dispatch & dedup
│   ├── utils/
│   │   ├── date.js                   # IST date formatting
│   │   └── sse.js                    # SSE client registry & broadcast helper
│   └── app.js                        # Express app wiring & middleware
├── tests/
│   └── app.test.js                   # End-to-end integration test suite
├── .env.example                      # Environment variable template
├── .gitignore
├── db.json                           # Seed database template
├── package.json
├── Procfile
├── server.js                         # Local/Node HTTP server entry point
└── vercel.json
```

---

## 6. Prerequisites & Dependencies

- **Node.js** `v18.0.0` or higher (tested on Node `v22.20.0`)
- **npm** `v9+`
- An active **SMTP account** (such as a Gmail account with 2-Step Verification and a 16-character App Password) for real-time OTP and email notifications.

### Production Dependencies (`package.json`)

| Package | Version | Purpose |
|---|---|---|
| `express` | `^4.19.2` | REST API server and static asset hosting |
| `bcryptjs` | `^2.4.3` | Password hashing |
| `jsonwebtoken` | `^9.0.2` | Stateless JWT session signing & verification |
| `nodemailer` | `^9.0.1` | Real-time SMTP email delivery |
| `pdfkit` | `^0.19.1` | Server-side PDF tax invoice generation |
| `firebase-admin` | `^13.10.0` | Optional Firebase Auth token verification |
| `cors` | `^2.8.5` | Cross-Origin Resource Sharing middleware |

---

## 7. Installation Instructions

```bash
git clone https://github.com/CHILKUR-DATTATHREYA/csk.git
cd csk
npm install
```

---

## 8. Environment Variable Configuration

Copy `.env.example` to `.env` in the project root and populate your credentials:

```bash
cp .env.example .env
```

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `NODE_ENV` | `development` | Environment mode |
| `APP_URL` | `http://localhost:3000` | Public base URL used in email links |
| `JWT_SECRET` | *(required in prod)* | Secret key for signing JWTs and HMAC OTP hashes |
| `LOCAL_DB_ONLY` | `1` | Set `1` to force local `db.json` storage |
| `PERSISTENT_DIR` | *(optional)* | Persistent disk directory (e.g. `/data` on Railway) |
| `CLOUD_DB_URL` | *(optional)* | Optional remote JSON store URL |
| `OTP_EXPIRY_MINUTES` | `10` | OTP validity window in minutes |
| `OTP_RESEND_COOLDOWN_SECONDS` | `30` | Minimum wait before resending an OTP |
| `OTP_MAX_ATTEMPTS` | `5` | Maximum wrong OTP verification attempts |
| `SMTP_HOST` | `smtp.gmail.com` | SMTP server hostname |
| `SMTP_PORT` | `587` | SMTP port (`587` STARTTLS or `465` SSL) |
| `SMTP_SECURE` | `false` | `true` for port `465`, `false` for `587` |
| `SMTP_USER` | *(required)* | SMTP login email address |
| `SMTP_PASS` | *(required)* | SMTP password or Gmail App Password |
| `SMTP_FROM` | `CSK Electronics <...>` | Sender display header |
| `ADMIN_EMAIL` | `cskelectronicservices@gmail.com` | Recipient for admin complaint alerts |

---

## 9. Frontend Setup & Execution

The frontend requires **no build step or bundler**. Express serves `public/` directly:
- Entry shell: `public/index.html`
- Design system: `public/css/styles.css`
- Scripts: `public/js/*.js`

---

## 10. Backend Setup & Execution

The backend starts via `server.js`, which loads `src/config/env.js` and boots `src/app.js`:

```bash
npm start
```

---

## 11. Database Configuration

- Locally, data is persisted atomically (temp-file write + rename) to `db.json`.
- For container/PaaS deployments with mounted volumes (e.g. Railway), set `PERSISTENT_DIR=/data`.
- Database collections: `users`, `requests`, `estimates`, `invoices`, `updates` (audit trail), `otpRecords` (HMAC-hashed OTPs), `emailLogs` (delivery status log), and `emailConfig`.

---

## 12. Email & Real-Time OTP Configuration

1. Enable **2-Step Verification** on your Gmail account.
2. Generate an **App Password** at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords).
3. Configure `SMTP_USER` and `SMTP_PASS` in `.env` (recommended) or via **Admin Dashboard → Settings Gear → Email & SMTP Settings**.
4. Click **Send Test Email** in Admin Settings to verify live SMTP connectivity.

> **Important:** OTP codes are never returned in API responses or auto-filled in the UI. If SMTP is unconfigured or unreachable, OTP endpoints return HTTP `503` and log the failure in `emailLogs`.

---

## 13. API Documentation & Endpoints

### Authentication (`/api/auth`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/auth/status` | Public | Firebase & auth configuration status |
| `GET` | `/api/auth/me` | Authenticated | Validates live user existence and returns profile |
| `POST` | `/api/auth/send-verification` | Public | Generates & emails 6-digit registration OTP |
| `POST` | `/api/auth/register` | Public | Verifies OTP (or Google token) and registers customer |
| `POST` | `/api/auth/send-login-otp` | Public | Emails 6-digit one-time login code to registered user |
| `POST` | `/api/auth/verify-login-otp` | Public | Verifies login OTP and returns JWT |
| `POST` | `/api/auth/login` | Public | Email/password or Firebase token sign-in |
| `POST` | `/api/auth/forgot-password` | Public | Emails 6-digit password reset OTP |
| `POST` | `/api/auth/reset-password` | Public | Verifies reset OTP and updates password |
| `POST` | `/api/auth/change-password` | Authenticated | Updates password after verifying current password |

### Admin (`/api/admin`, requires `admin` role)

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/admin/stats` | Live counts of customers, technicians, repairs, and revenue |
| `GET` | `/api/admin/users` | List all users (without password hashes) |
| `POST` | `/api/admin/users` | Create customer or technician and email credentials |
| `DELETE` | `/api/admin/users/:id` | Permanently delete user, clean related records, revoke access |
| `GET` | `/api/admin/requests` | List all complaints with customer, tech, estimate & invoice |
| `PATCH` | `/api/admin/requests/:id/status` | Manually update status and notify Customer/Tech/Admin |
| `DELETE` | `/api/admin/requests/:id` | Permanently delete service request & linked estimate/invoice |
| `POST` | `/api/admin/assign` | Assign/reassign technician and notify all roles |
| `GET` | `/api/admin/email-logs` | View SMTP email delivery status logs (`sent` / `failed`) |
| `GET/POST` | `/api/admin/email-config` | Read or update SMTP configuration |
| `POST` | `/api/admin/email-config/test` | Verify SMTP connection and send test email |
| `GET/DELETE` | `/api/admin/audit-logs` | View or delete system audit log entries |

### Customer, Technician & Shared Requests

| Method | Endpoint | Role | Description |
|---|---|---|---|
| `POST` | `/api/customer/request` | Customer | Raise complaint (emails Customer + Admin) |
| `GET` | `/api/customer/requests` | Customer | List customer's complaints & history |
| `POST` | `/api/customer/estimate/respond` | Customer | Approve/reject estimate (emails all 3 roles) |
| `GET` | `/api/technician/requests` | Tech / Admin | List assigned repair jobs |
| `POST` | `/api/technician/estimate` | Tech / Admin | Submit inspection estimate (emails all 3 roles) |
| `POST` | `/api/technician/complete` | Tech / Admin | Generate PDF invoice & mark complete (emails all 3 roles) |
| `GET` | `/api/requests/:id` | Authorized | Full request details, estimate, invoice, history |
| `POST` | `/api/requests/:id/close` | Cust / Tech / Admin | Close resolved request (emails all 3 roles) |
| `POST` | `/api/invoice/:id/sign` | Customer / Admin | Save digital signature & email signed PDF |
| `GET` | `/api/notifications/sse` | Public Stream | Real-time SSE event stream |

---

## 14. Authentication & Role-Based Access

- **Customer**: Registers via real-time Email OTP (or Google Sign-In), submits complaints, tracks progress, approves/rejects estimates, digitally signs invoices, and closes resolved requests.
- **Technician**: Views assigned jobs, submits inspection findings and cost estimates, completes repairs, and generates tax invoices.
- **Admin**: Manages users (creation & permanent deletion), assigns/reassigns technicians, updates request statuses, monitors dashboard drill-downs, inspects audit trails & email delivery logs, and configures SMTP.

---

## 15. Running the Application Locally

```bash
# 1. Configure .env from .env.example
# 2. Start server with local JSON database
npm run dev:local
# Or standard start
npm start
```

Open **[http://localhost:3000](http://localhost:3000)** in your browser.

---

## 16. Testing Instructions

Run the automated end-to-end integration test suite:

```bash
npm test
```

The test suite verifies:
- SMTP failure handling without OTP auto-fill or fallback leaks
- Real-time Email OTP generation, validation, cooldown, single-use, and expiration
- Passwordless Email OTP login and OTP password reset
- Permanent user deletion, related record cleanup, JWT revocation, and disk persistence
- Role-based automated email notifications across the full repair lifecycle with deduplication and PDF attachments

---

## 17. Application Screenshots

| Login & Brand Showcase | Admin Dashboard |
|---|---|
| ![Login Page](screenshots/login_page.png) | ![Admin Dashboard](screenshots/admin_dashboard.png) |

| Customer Repair Tracker | Technician Dashboard |
|---|---|
| ![Customer Dashboard](screenshots/customer_dashboard.png) | ![Technician Dashboard](screenshots/technician_dashboard.png) |

| Digital Signature Pad | Repair Workflow |
|---|---|
| ![Digital Signature](screenshots/signature.png) | ![Repair Workflow](screenshots/workflow.png) |

---

## 18. Deployment Instructions

- **Vercel**: Uses `vercel.json` and `api/index.js`. Set environment variables (`JWT_SECRET`, `SMTP_*`, `ADMIN_EMAIL`, and optional `CLOUD_DB_URL` / `FIREBASE_*`) in Vercel Project Settings.
- **Railway / Render / VPS**: Uses `Procfile` (`web: node server.js`). Mount a persistent volume and set `PERSISTENT_DIR=/data` along with `LOCAL_DB_ONLY=1` and `SMTP_*` environment variables.

---

## 19. Troubleshooting & Common Issues

| Issue | Resolution |
|---|---|
| **`535 BadCredentials` on Gmail SMTP** | Use a Gmail **App Password** (16 characters) instead of your normal Google account password, and ensure 2-Step Verification is enabled. |
| **OTP email not arriving** | Check **Admin → Email Logs** for delivery errors, verify `SMTP_USER` / `SMTP_PASS` in `.env` or Admin Email Settings, and check the Spam folder. |
| **Deleted user token still cached in browser** | On reload, `/api/auth/me` checks live database presence and automatically clears `localStorage` if the account was deleted. |
| **Port `3000` already in use** | Set `PORT=3001` in `.env` and restart the server. |

---

<div align="center">

Developed by **[CHILKUR DATTATHREYA](https://github.com/CHILKUR-DATTATHREYA)** &bull; CSK Electronics Services

</div>
