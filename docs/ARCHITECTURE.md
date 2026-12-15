# SARVAM 2027 — Frontend Architecture Notes (Phases 01–07)

## Deployment Boundary
Only the `public/` directory is served publicly on **Vercel** (`outputDirectory: "public"` in `vercel.json`, with private paths excluded via `.vercelignore`). Private documentation (`docs/`), design mockups (`design-references/`), database migrations & Edge Functions (`supabase/`), and environment templates (`.env.example`) remain outside `public/`.

## Typography & Palette
- **Headings / Editorial Display**: Playfair Display
- **UI, Navigation, Body, Forms, Numerical Statistics**: Poppins
- **Palette**:
  - Primary burgundy: `#8D2948`
  - Deep burgundy: `#651D34`
  - Dusty rose: `#D5B6BF`
  - Soft blush: `#F0E4E5`
  - Porcelain: `#FCF8F5`
  - White: `#FFFFFF`
  - Primary text: `#291F25`

## Participating Departments
Exactly three departments are supported across all views and calculations:
1. `CHE` — Computer Hardware Engineering
2. `EE` — Electrical Engineering
3. `ME` — Mechanical Engineering

## Future Supabase Integration Contract
`public/js/data-service.js`, `public/js/student-data.js`, and `public/js/admin-data.js` expose clean asynchronous adapter contracts returning zero/empty initial states across all 41 pages. Replacing those adapter bodies with authenticated Supabase queries, Row Level Security policies, Edge Functions, and Realtime subscriptions during backend integration updates desktop and mobile views without altering DOM rendering logic. See [FRONTEND_AUDIT_PHASE07.md](./FRONTEND_AUDIT_PHASE07.md) for the complete 19-module backend integration inventory.

## Safe DOM Rendering
All dynamic values in `public/js/` are rendered using `textContent` and `document.createElement()` to avoid HTML injection / XSS vulnerabilities.
