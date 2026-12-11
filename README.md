# BitPay rewards

BitPay uses Supabase Auth and Postgres for accounts, point balances, redemption requests, and administrator review. GCash and PayMaya transfers are **manual**: an admin sends a transfer outside the website, then records its reference in the admin dashboard. Accepting a request does not send money.

## Run locally

This is a static HTML/CSS/JavaScript site hosted locally through a small ASP.NET Core server. Run `dotnet run --urls "http://127.0.0.1:8001"` and open `http://127.0.0.1:8001/`. You can also run the **Serve BitPay locally** task for the separate static server at `http://127.0.0.1:8000/`. Keep the server running while using the preview; stop it with Ctrl+C. Localhost only works on this computer, so share the public Netlify URL with other people.

## Go-live setup

The current BitPay site is published at [https://zippy-sopapillas-2f3e39.netlify.app](https://zippy-sopapillas-2f3e39.netlify.app) and is responsive on phones. Its Supabase project has the browser-safe connection config and database migrations installed.

1. Email/password authentication and new-user signups are enabled. Email confirmation is currently off, so new members can sign in immediately but their email addresses are not verified. Enable custom SMTP before relying on password recovery for people outside the Supabase project team; Supabase's default sender is restricted to team addresses and has a low send limit. If email confirmation is enabled later, custom SMTP is also required for signup confirmation messages.
2. For a new Supabase project, run [`supabase/migrations/20261204234500_initial_schema.sql`](./supabase/migrations/20261204234500_initial_schema.sql), [`supabase/migrations/20261210021500_spin_wheel.sql`](./supabase/migrations/20261210021500_spin_wheel.sql), [`supabase/migrations/20261210022200_paymaya_redemptions.sql`](./supabase/migrations/20261210022200_paymaya_redemptions.sql), [`supabase/migrations/20261210023000_member_ranks.sql`](./supabase/migrations/20261210023000_member_ranks.sql), and [`supabase/migrations/20261210024000_referral_rewards.sql`](./supabase/migrations/20261210024000_referral_rewards.sql), in that order, in the Supabase SQL Editor.
3. For a new Supabase project, add its URL and **public anon/publishable key** to [`supabase-config.js`](./supabase-config.js). The anon key is designed for browser use and is protected by RLS. **Never put a `service_role` key, database password, or other secret in this file.**
4. The current public deployment is `https://zippy-sopapillas-2f3e39.netlify.app`. To publish future updates, upload a refreshed deployment ZIP to this Netlify site. A custom domain can be added after it is registered; follow the DNS records Netlify displays. Do not use `file://` for live accounts.
5. Supabase Auth uses `https://zippy-sopapillas-2f3e39.netlify.app` as its Site URL and allows redirects to that HTTPS site and local development. Keep the Supabase Site URL and redirect allowlist synchronized if the Netlify URL or a registered custom domain changes. Referral links from local previews point to the public Netlify site so other people can open them; HTTPS deployments use their current host.
6. Register your own account (confirm its email if confirmation is enabled), then grant administrator access from the Supabase SQL Editor. Replace the email before running:

   ```sql
   update auth.users
   set raw_app_meta_data =
     coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb
   where lower(email) = lower('owner@example.com');
   ```

   Sign out and back in so the administrator role is included in a fresh session token. Never grant admin roles through user-editable metadata.
7. Test registration, sign-in, password recovery, one daily check-in, five wheel spins and a rejected sixth spin, a referral through confirmed signup and verified activity, the 1,500-point inviter credit, withdrawal blocked before the fifth valid referral, and the manual-paid workflow before opening the site to users.

Until Supabase is configured and the migration is applied, account actions and real balances are unavailable. The UI shows a setup notice rather than creating fake users, points, or requests.

## Points and redemption

- The database credits 10 points per account per Manila calendar day using an atomic server-side function. Duplicate claims are rejected by a database uniqueness constraint.
- The prize wheel allows five server-verified spins per account per Manila calendar day and resets at 12:00 AM Manila time. It awards 20, 50, or 1,000 points; equal-looking wheel slices are decorative and do not represent the server-side prize odds, which are not displayed to players.
- Each valid referral earns the inviter 1,500 points after the friend confirms their email and completes a server-verified daily check-in or wheel spin. Each referred account counts once. Five valid referrals permanently unlock withdrawal requests; users still need at least 100 available points per ₱50 request.
- Leaderboard rank tiers use lifetime positive points earned, including check-ins, wheel prizes, referral bonuses, and admin credits; spending or redeeming points does not lower a tier. Tiers are Unranked below 1,000, Elite at 1,000, Master at 5,000, Grandmaster at 10,000, Honor at 50,000, and Savage at 100,000 points. The leaderboard score still reflects its selected time period.
- A request uses exactly 100 available points for a ₱50 GCash or PayMaya transfer after the five-referral withdrawal requirement is met. Pending and accepted requests reserve those points; a declined request releases them. A completed manual payout debits the points in the ledger.
- Requests start Pending. Admins may accept or decline them. Accepting only approves the request; it does not initiate a transfer.
- GCash and PayMaya requests are reviewed and paid manually. To pay, the admin sends ₱50 to the selected wallet number using their authorized account, then checks the confirmation box and records the transfer reference. Only then does the request become Paid. The wallet number is cleared after payment is recorded or the request is declined.
- No GCash or PayMaya API, automated transfer, banking integration, or provider credentials are used by this site.
- Other tasks, ads, and surveys do not award points until their verification and funding rules are implemented.

## Security model

- Supabase Auth owns passwords and sessions; this application never receives or stores password hashes.
- Row-level security restricts profile, ledger, check-in, and redemption reads to the owner or an administrator. Referral records are not directly readable; an authenticated summary RPC returns only the signed-in user’s counts and referral totals. The browser has no direct write access to the ledger or request status.
- Database functions derive the user ID from the authenticated session, validate request conditions, and perform changes transactionally.
- Admin role checks use server-managed `app_metadata`; referral bonuses, status reviews, and manual payment records are written to the audit log.
- The browser contains only the Supabase public anon/publishable key. Never expose a service-role key.
- GCash and PayMaya numbers are sensitive personal information. Restrict Supabase project access, use HTTPS, set a retention policy, and review access logs. The website stores them only while a request is pending or accepted.

## Leaderboard

The Earn page calls the Postgres `leaderboard` function for Today, This Week, or This Month. It aggregates only positive points in the server ledger and returns usernames and points, not full names or email addresses. Period boundaries use Manila time.
