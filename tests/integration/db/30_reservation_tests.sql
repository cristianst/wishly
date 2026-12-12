-- Tests for migration 20261212100000_account_reservations.sql.
\set ON_ERROR_STOP on

insert into auth.users (id) values
  ('00000000-0000-0000-0000-0000000000e1'), -- owner of "Res list"
  ('00000000-0000-0000-0000-0000000000e2'), -- friend
  ('00000000-0000-0000-0000-0000000000e3'), -- second friend
  ('00000000-0000-0000-0000-0000000000e4'), -- owner of "Other res list"
  ('00000000-0000-0000-0000-0000000000e5'); -- anonymous visitor (is_anonymous in the login claims)

do $$
declare e1 uuid := '00000000-0000-0000-0000-0000000000e1'; e4 uuid := '00000000-0000-0000-0000-0000000000e4'; l1 uuid; l2 uuid;
begin
  set local role authenticated;
  perform tests.login(e1);
  insert into public.wishlists (owner_id, title) values (e1, 'Res list') returning id into l1;
  insert into public.wishlist_items (wishlist_id, title) values (l1, 'Alpha'), (l1, 'Beta');
  perform tests.login(e4);
  insert into public.wishlists (owner_id, title) values (e4, 'Other res list') returning id into l2;
  insert into public.wishlist_items (wishlist_id, title) values (l2, 'Gamma');
  reset role;
end $$;

create temp table fx as
select
  (select share_token from public.wishlists where title = 'Res list') as tok,
  (select share_token from public.wishlists where title = 'Other res list') as other_tok,
  (select id from public.wishlist_items where title = 'Alpha') as alpha,
  (select id from public.wishlist_items where title = 'Beta') as beta,
  (select id from public.wishlist_items where title = 'Gamma') as gamma;
grant select on fx to anon, authenticated, service_role;

-- Only signed-in accounts may reserve; anonymous visitors cannot even call the functions.
do $$
begin
  set local role anon;
  perform tests.expect_error('anon reserve', $q$select public.reserve_gift('x', gen_random_uuid())$q$, '42501');
  perform tests.expect_error('anon cancel', $q$select public.cancel_gift('x', gen_random_uuid())$q$, '42501');
  reset role;
  set local role authenticated;
  perform tests.login('00000000-0000-0000-0000-0000000000e5', true);
  if public.reserve_gift((select tok from fx), (select alpha from fx)) <> 'sign_in_required' then
    perform tests.fail('anonymous account must not reserve');
  end if;
  if public.cancel_gift((select tok from fx), (select alpha from fx)) <> 'sign_in_required' then
    perform tests.fail('anonymous account must not cancel');
  end if;
  reset role;
end $$;

-- Owners cannot reserve their own gifts.
do $$
declare fx_ record;
begin
  select * into fx_ from fx;
  set local role authenticated;
  perform tests.login('00000000-0000-0000-0000-0000000000e1');
  if public.reserve_gift(fx_.tok, fx_.alpha) <> 'own_list' then perform tests.fail('owner reserved own gift'); end if;
  reset role;
end $$;

-- Reserve lifecycle for a friend.
do $$
declare fx_ record;
begin
  select * into fx_ from fx;
  set local role authenticated;
  perform tests.login('00000000-0000-0000-0000-0000000000e2');
  if public.reserve_gift(fx_.tok, fx_.alpha) <> 'created' then perform tests.fail('friend should reserve'); end if;
  if public.reserve_gift(fx_.tok, fx_.alpha) <> 'already_yours' then perform tests.fail('repeat should be idempotent'); end if;
  reset role;

  set local role authenticated;
  perform tests.login('00000000-0000-0000-0000-0000000000e3');
  if public.reserve_gift(fx_.tok, fx_.alpha) <> 'conflict' then perform tests.fail('second friend should conflict'); end if;
  if public.reserve_gift(fx_.other_tok, fx_.alpha) <> 'not_found' then perform tests.fail('gift from another list'); end if;
  if public.reserve_gift(fx_.tok, gen_random_uuid()) <> 'not_found' then perform tests.fail('unknown gift'); end if;
  if public.reserve_gift(repeat('z', 64), fx_.beta) <> 'not_found' then perform tests.fail('unknown token'); end if;
  if public.reserve_gift('short', fx_.beta) <> 'not_found' then perform tests.fail('malformed token'); end if;
  reset role;

  if (select count(*) from public.reservations where item_id = fx_.alpha) <> 1 then
    perform tests.fail('exactly one reservation per gift');
  end if;
end $$;

-- Cancelling only ever affects your own reservation.
do $$
declare fx_ record;
begin
  select * into fx_ from fx;
  set local role authenticated;
  perform tests.login('00000000-0000-0000-0000-0000000000e3');
  if public.cancel_gift(fx_.tok, fx_.alpha) <> 'not_yours' then perform tests.fail('second friend cancelled someone else'); end if;
  if public.cancel_gift(fx_.tok, fx_.beta) <> 'none' then perform tests.fail('cancel with nothing reserved'); end if;
  reset role;

  if (select count(*) from public.reservations where item_id = fx_.alpha) <> 1 then
    perform tests.fail('a foreign cancel removed the reservation');
  end if;

  set local role authenticated;
  perform tests.login('00000000-0000-0000-0000-0000000000e2');
  if public.cancel_gift(fx_.tok, fx_.alpha) <> 'cancelled' then perform tests.fail('holder should cancel'); end if;
  if public.cancel_gift(fx_.tok, fx_.alpha) <> 'none' then perform tests.fail('repeated cancel is a no-op'); end if;
  reset role;

  set local role authenticated;
  perform tests.login('00000000-0000-0000-0000-0000000000e3');
  if public.reserve_gift(fx_.tok, fx_.alpha) <> 'created' then perform tests.fail('released gift should be reservable'); end if;
  reset role;
end $$;

-- Status: the owner sees none; a viewer sees whether it is taken and whether it is theirs.
do $$
declare fx_ record; owner_view jsonb; friend_view jsonb; other_view jsonb; anon_view jsonb; alpha_owner jsonb; alpha_friend jsonb; alpha_other jsonb; alpha_anon jsonb;
begin
  select * into fx_ from fx;
  set local role service_role;
  owner_view := public.get_public_wishlist(fx_.tok, '00000000-0000-0000-0000-0000000000e1');
  friend_view := public.get_public_wishlist(fx_.tok, '00000000-0000-0000-0000-0000000000e3'); -- current holder
  other_view := public.get_public_wishlist(fx_.tok, '00000000-0000-0000-0000-0000000000e2'); -- not the holder
  anon_view := public.get_public_wishlist(fx_.tok);
  reset role;

  if (owner_view ->> 'ownerView')::boolean is not true then perform tests.fail('owner view not flagged'); end if;
  select i into alpha_owner from jsonb_array_elements(owner_view -> 'items') i where i ->> 'title' = 'Alpha';
  if alpha_owner ->> 'reserved' is not null or alpha_owner ->> 'reservedByViewer' is not null then
    perform tests.fail('owner can see reservation status: ' || alpha_owner::text);
  end if;

  select i into alpha_friend from jsonb_array_elements(friend_view -> 'items') i where i ->> 'title' = 'Alpha';
  if (alpha_friend ->> 'reserved')::boolean is not true then perform tests.fail('friend should see Alpha taken'); end if;
  if (alpha_friend ->> 'reservedByViewer')::boolean is not true then perform tests.fail('friend should see own hold'); end if;

  select i into alpha_other from jsonb_array_elements(other_view -> 'items') i where i ->> 'title' = 'Alpha';
  if (alpha_other ->> 'reserved')::boolean is not true then perform tests.fail('other friend should see Alpha taken'); end if;
  if (alpha_other ->> 'reservedByViewer')::boolean is not false then perform tests.fail('other friend wrongly sees a hold'); end if;

  select i into alpha_anon from jsonb_array_elements(anon_view -> 'items') i where i ->> 'title' = 'Alpha';
  if (alpha_anon ->> 'reserved')::boolean is not true then perform tests.fail('guest should see Alpha taken'); end if;
  if alpha_anon ->> 'reservedByViewer' is not null then perform tests.fail('guest without login has no hold'); end if;

  if (anon_view ->> 'ownerView')::boolean is true then perform tests.fail('anonymous view flagged as owner'); end if;
  if owner_view::text like '%00000000-0000-0000-0000-0000000000e3%'
     or friend_view::text like '%00000000-0000-0000-0000-0000000000e1%' then
    perform tests.fail('user ids leaked into a public payload');
  end if;
end $$;

-- Reservations are invisible to clients: no direct access at all.
do $$
begin
  set local role authenticated;
  perform tests.login('00000000-0000-0000-0000-0000000000e1');
  perform tests.expect_error('owner reads reservations', 'select * from public.reservations', '42501');
  perform tests.expect_error('owner calls status function',
    $q$select public.get_reserved_item_ids(gen_random_uuid())$q$, '42883');
  reset role;
end $$;

do $$
begin
  if to_regprocedure('public.reserve_item(text,uuid,text)') is not null
     or to_regprocedure('public.cancel_reservation(text,uuid,text)') is not null
     or to_regprocedure('public.reservation_ownership(text,jsonb)') is not null
     or to_regprocedure('public.get_reserved_item_ids(uuid)') is not null then
    perform tests.fail('old secret-based functions still exist');
  end if;
end $$;

-- A reservation must name a holder (user or legacy claim hash).
do $$
declare fx_ record;
begin
  select * into fx_ from fx;
  perform tests.expect_error('reservation without holder',
    format('insert into public.reservations (item_id) values (%L)', fx_.gamma), '23514');
end $$;

-- Gift deletion removes its reservation; deleting a user removes their reservations.
do $$
declare fx_ record;
begin
  select * into fx_ from fx;
  set local role authenticated;
  perform tests.login('00000000-0000-0000-0000-0000000000e1');
  delete from public.wishlist_items where id = fx_.beta;
  reset role;
  if (select count(*) from public.reservations where item_id = fx_.beta) <> 0 then
    perform tests.fail('reservation survived its gift');
  end if;
end $$;

do $$
declare fx_ record; n bigint;
begin
  select * into fx_ from fx;
  delete from auth.users where id = '00000000-0000-0000-0000-0000000000e3';
  select count(*) into n from public.reservations where user_id = '00000000-0000-0000-0000-0000000000e3';
  if n <> 0 then perform tests.fail('reservations survived their user'); end if;
end $$;

\echo 'Reservation database tests passed.'
