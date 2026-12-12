-- Account-based reservations.
--  * Reserving requires a signed-in (non-anonymous) account; no browser-held secrets any more.
--  * The list owner never learns reservation status: get_public_wishlist omits it for the owner's own view.
--  * Reservations stay invisible to clients; the browser uses the two RPCs below, which act on auth.uid().
--  * claim_token_hash is kept (nullable) so existing rows stay valid; a later release drops it.

-- ------------------------------------------------------------ schema
alter table public.reservations add column user_id uuid references auth.users (id) on delete cascade;
alter table public.reservations alter column claim_token_hash drop not null;
alter table public.reservations add constraint reservations_holder_present
  check (user_id is not null or claim_token_hash is not null);
create index reservations_user_id_idx on public.reservations (user_id);

-- ------------------------------------------------- reserve and cancel
create function public.reserve_gift(p_token text, p_item_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_wishlist uuid;
  v_owner uuid;
  v_holder uuid;
  v_attempt integer := 0;
begin
  if v_uid is null or coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) then
    return 'sign_in_required';
  end if;
  if not (p_token ~ '^[A-Za-z0-9_-]{32,128}$') then return 'not_found'; end if;

  select w.id, w.owner_id into v_wishlist, v_owner
    from public.wishlists w
   where w.share_token = p_token;
  if v_wishlist is null then return 'not_found'; end if;

  if not exists (select 1 from public.wishlist_items i where i.id = p_item_id and i.wishlist_id = v_wishlist) then
    return 'not_found';
  end if;
  if v_owner = v_uid then return 'own_list'; end if;

  loop
    v_attempt := v_attempt + 1;
    begin
      insert into public.reservations (item_id, user_id)
      values (p_item_id, v_uid)
      on conflict (item_id) do nothing;
    exception when foreign_key_violation then
      return 'not_found'; -- the gift was deleted while we were reserving it
    end;
    if found then return 'created'; end if;

    select r.user_id into v_holder from public.reservations r where r.item_id = p_item_id;
    if found then
      return case when v_holder = v_uid then 'already_yours' else 'conflict' end;
    end if;
    -- The holder cancelled between our conflict and our read: try again.
    if v_attempt >= 3 then return 'conflict'; end if;
  end loop;
end;
$$;

-- Returns: cancelled | none (nothing to cancel) | not_yours | not_found | sign_in_required.
create function public.cancel_gift(p_token text, p_item_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_wishlist uuid;
begin
  if v_uid is null or coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) then
    return 'sign_in_required';
  end if;
  if not (p_token ~ '^[A-Za-z0-9_-]{32,128}$') then return 'not_found'; end if;

  select w.id into v_wishlist from public.wishlists w where w.share_token = p_token;
  if v_wishlist is null then return 'not_found'; end if;
  if not exists (select 1 from public.wishlist_items i where i.id = p_item_id and i.wishlist_id = v_wishlist) then
    return 'not_found';
  end if;

  -- Only the holder's own row can be deleted; anyone else's reservation is left alone.
  delete from public.reservations r where r.item_id = p_item_id and r.user_id = v_uid;
  if found then return 'cancelled'; end if;
  if exists (select 1 from public.reservations r where r.item_id = p_item_id) then return 'not_yours'; end if;
  return 'none';
end;
$$;

-- ----------------------------------------------- public (viewer-aware)
-- The viewer is the caller's user id, resolved by the Edge Function from a verified login (or null).
-- For the list's owner the reservation fields are null: status is a surprise, so the owner never sees it.
drop function public.get_public_wishlist(text);

create function public.get_public_wishlist(p_token text, p_viewer uuid default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'title', w.title,
    'description', w.description,
    'ownerView', p_viewer is not null and w.owner_id = p_viewer,
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', i.id,
          'title', i.title,
          'description', i.description,
          'productUrl', i.product_url,
          'imageUrl', i.image_url,
          'price', i.price,
          'currency', i.currency,
          'reserved', case when w.owner_id = p_viewer then null
                           else exists (select 1 from public.reservations r where r.item_id = i.id) end,
          'reservedByViewer', case when p_viewer is null or w.owner_id = p_viewer then null
                                   else exists (select 1 from public.reservations r
                                                 where r.item_id = i.id and r.user_id = p_viewer) end
        )
        order by i.created_at, i.id
      )
      from public.wishlist_items i
      where i.wishlist_id = w.id
    ), '[]'::jsonb)
  )
  from public.wishlists w
  where p_token ~ '^[A-Za-z0-9_-]{32,128}$' and w.share_token = p_token
$$;

-- --------------------------------------------------- old machinery out
-- Status must never reach the owner: the reservation-status function is removed outright.
drop function if exists public.get_reserved_item_ids(uuid);
drop function if exists public.reservation_ownership(text, jsonb);
drop function if exists public.cancel_reservation(text, uuid, text);
drop function if exists public.reserve_item(text, uuid, text);

-- ------------------------------------------------------------ grants
revoke all on function public.reserve_gift(text, uuid) from public, anon;
revoke all on function public.cancel_gift(text, uuid) from public, anon;
revoke all on function public.get_public_wishlist(text, uuid) from public, anon, authenticated;
grant execute on function public.reserve_gift(text, uuid) to authenticated;
grant execute on function public.cancel_gift(text, uuid) to authenticated;
grant execute on function public.get_public_wishlist(text, uuid) to service_role;
