-- Phone gifts' source (Moshe Henig, 2026-12-27): "When I made a phone donation it came in as an online payment page
-- donation ... change the source for phone donation as a phone donation ... you could make the processing fees the
-- same as online fees". Gifts taken on the donation phone line are recorded with the source "Phone donation" (id
-- Phone) instead of "Online payment page" (id Online), and their processing fee is worked out exactly as for the
-- online payment page.
--
-- Additive and safe to run again: a new source row per organization (and for new ones), fee_processor counts Phone with
-- Online, record_gateway_result gives phone-line gifts the Phone source (on the live definition; nothing else in it
-- changes), and the phone-line gifts already recorded (created_by 'Phone donation line', any status, and their part
-- refunds) move from Online to Phone with their fees untouched. Nothing is deleted; no online payment page gift is
-- touched.

-- The source, for every organization, and for each new one.
insert into public.sources (org_id, id, name) select o.id, 'Phone', 'Phone donation' from public.organizations o on conflict do nothing;

create or replace function public.seed_phone_source() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.sources (org_id, id, name) values (new.id, 'Phone', 'Phone donation') on conflict do nothing;
  return new;
end $$;
revoke execute on function public.seed_phone_source() from public, anon, authenticated;
drop trigger if exists seed_phone_source on public.organizations;
create trigger seed_phone_source after insert on public.organizations for each row execute function public.seed_phone_source();

-- The fee: a phone gift goes through the same processor rule as the online payment page's (cards taken in the app).
create or replace function public.fee_processor(p_source text, p_donary_id text, p_gateway_id text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_source ilike '%cartis%' or p_source ilike '%elevon%' then 'elevon'
    when p_source ilike 'sola%' or p_source ilike '%cardknox%' then 'sola'
    when p_gateway_id is not null and p_source in ('Manual', 'Online', 'Phone') then 'sola'   -- cards taken in the app (page, office, phone line)
    when p_donary_id is not null or p_source ilike '%donary%' then 'donary'
  end
$$;

-- New phone-line gifts: the Phone source (recurring payments keep Manual, as before).
do $$
declare v_def text; v_new text;
  v_old text := $s$case when v_online and g.recurring_id is null then 'Online' else 'Manual' end$s$;
  v_phone text := $s$case when g.requested_email = 'Phone donation line' and g.recurring_id is null then 'Phone' when v_online and g.recurring_id is null then 'Online' else 'Manual' end$s$;
begin
  select pg_get_functiondef(p.oid) into v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'record_gateway_result';
  if position(v_phone in v_def) > 0 then return; end if;   -- already done
  v_new := replace(v_def, v_old, v_phone);
  if v_new = v_def then raise exception 'record_gateway_result: source step not found'; end if;
  execute v_new;
end $$;

-- Phone-line gifts already recorded: the Phone source. Fees stay exactly as recorded (oizer.keep_fee, and a source
-- change alone never brings a fee again). Only rows the phone line made, and their part refunds.
select set_config('oizer.keep_fee', 'on', true);
update public.donations d set source = 'Phone'
where d.created_by = 'Phone donation line' and (d.source = 'Online' or d.source is null);
update public.donations r set source = 'Phone'
where r.refund_of is not null and r.source = 'Online'
  and exists (select 1 from public.donations d where d.org_id = r.org_id and d.id = r.refund_of and d.created_by = 'Phone donation line');
select set_config('oizer.keep_fee', '', true);
