-- The interface accent per organization (Moshe Henig, approved by Shulim, 2026-12-31): Oizer goes back to the indigo
-- FundBase used before the rename and rebranding (#4f46e5, with #7c3aed where it was used); every other organization
-- keeps Fund teal (#0E8A74). A setting, not code: organizations.accent ('teal', the default, or 'indigo'), changed by
-- the Super Admin. The app puts it on the page (data-accent) and the stylesheet carries each accent's full set of
-- shades (light and dark), so contrast stays right; the free "Primary color" override is unchanged.
--
-- Additive only: one new column with its default and two functions; Oizer's new column is set to indigo.
-- Nothing is deleted.

alter table public.organizations add column if not exists accent text not null default 'teal' check (accent in ('teal', 'indigo'));

-- Oizer (Moshe Henig's request, approved by Shulim).
update public.organizations set accent = 'indigo' where id = '00000000-0000-4000-8000-000000000001';

-- The accent for a page: public, because the payment page shows it before anyone signs in (it's only 'teal' or
-- 'indigo'). Teal for an unknown organization.
create or replace function public.org_accent(p_org uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select o.accent from public.organizations o where o.id = p_org), 'teal')
$$;

-- The Super Admin's change, for their organization.
create or replace function public.save_org_accent(p_accent text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_super_admin('the accent color');
  if coalesce(p_accent, '') not in ('teal', 'indigo') then raise exception 'Choose Fund teal or Indigo'; end if;
  update public.organizations set accent = p_accent where id = public.current_org_id();
  perform public.write_activity(public.current_org_id(), 'org_accent_changed', 'organizations', public.current_org_id()::text, null,
    jsonb_build_object('accent', p_accent));
end $$;

-- Admins edit the organization's other details through the table (column grants, 20261102000000); accent isn't
-- one of those columns, so it changes only through save_org_accent.

revoke execute on function public.org_accent(uuid) from public;
grant execute on function public.org_accent(uuid) to anon, authenticated, service_role;
revoke execute on function public.save_org_accent(text) from public, anon;
grant execute on function public.save_org_accent(text) to authenticated;
