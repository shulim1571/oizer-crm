-- Campaign balance phone line -> donation phone line (Shulim, 2026-12-28): when the organization's donor phone line is
-- on, the balance line opens with "To check a campaign balance, press 1. To make a donation, press 2." and 2 transfers
-- the call to the organization's own donation number (Settings > Messaging > Donor Phone Line). Nothing is hardcoded:
-- the number is read per organization, each call.
--
-- Additive only: one new server-only function. Nothing existing changes.

-- The organization's donation phone number to transfer to: only while its donor phone line is on, only a valid E.164
-- number, and never the number that was called (a transfer to the same line would loop).
create or replace function public.phone_donation_number(p_org uuid, p_to text) returns text
language sql stable security definer set search_path = '' as $$
  select s.phone_number from public.donor_line_settings s
  where s.org_id = p_org and s.enabled and s.phone_number ~ '^\+[1-9][0-9]{7,14}$'
    and s.phone_number is distinct from public.normalize_phone(p_to)
$$;

revoke execute on function public.phone_donation_number(uuid, text) from public, anon, authenticated;
grant execute on function public.phone_donation_number(uuid, text) to service_role;
