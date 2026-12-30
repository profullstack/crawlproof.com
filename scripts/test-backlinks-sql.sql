-- Behaviour checks for 20261230120000_backlink_marketplace.sql. Run against a
-- throwaway database that has the migration applied; everything rolls back.
begin;
insert into profiles(id) values
  ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b'), ('00000000-0000-0000-0000-00000000000c');
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000000a';  -- seller
  b uuid := '00000000-0000-0000-0000-00000000000b';  -- buyer
  x uuid := '00000000-0000-0000-0000-00000000000c';  -- bystander
  r record; n int; rows jsonb; c uuid; c2 uuid; o1 uuid; o2 uuid; ok boolean;
begin
  -- 5,000 rows in one call
  select jsonb_agg(jsonb_build_object('url', 'https://site'||g||'.com/', 'domain', 'site'||g||'.com', 'link_cents', 5000, 'niche', case when g % 2 = 0 then 'saas' else 'crypto' end))
    into rows from generate_series(1, 5000) g;
  select * into r from bl_bulk_upsert(s, rows, false, 20000);
  assert r.inserted = 5000 and r.updated = 0 and r.skipped = 0, 'bulk insert';
  select * into r from bl_bulk_upsert(s, rows, false, 20000);
  assert r.inserted = 0 and r.skipped = 5000, 'existing rows are left alone';
  select * into r from bl_bulk_upsert(s, '[{"url":"https://site1.com/","domain":"site1.com","link_cents":9900},{"url":"https://new.com/","domain":"new.com"}]', true, 20000);
  assert r.inserted = 1 and r.updated = 1, 'update existing';
  assert (select link_cents = 9900 and niche = 'crypto' from bl_listings where url = 'https://site1.com/'), 'only given keys change';
  begin
    perform bl_bulk_upsert(s, '[{"url":"https://over.com/","domain":"over.com"}]', false, 5001);
    assert false, 'limit not enforced';
  exception when check_violation then null; end;

  -- mass price edits by filter, by id, and by percent; other owners untouched
  perform bl_bulk_upsert(x, '[{"url":"https://site2.com/","domain":"site2.com","link_cents":700,"niche":"saas"}]', false, 20000);
  n := bl_bulk_update(s, null, 'saas', null, '{"post_cents": 12000}', null);
  assert n = 2500, 'filter update count ' || n;
  n := bl_bulk_update(s, null, 'saas', null, '{}', 10);
  assert n = 2500 and (select link_cents = 5500 and post_cents = 13200 from bl_listings where owner_id = s and url = 'https://site2.com/'), 'percent';
  n := bl_bulk_update(s, null, null, null, '{}', -99);
  assert (select min(link_cents) = 500 from bl_listings where owner_id = s), 'clamped to the minimum';
  assert (select link_cents = 700 from bl_listings where owner_id = x), 'another owner is never touched';
  n := bl_bulk_update(s, (select array_agg(id) from bl_listings where owner_id = x), null, null, '{"link_cents": 500}', null);
  assert n = 0, 'cannot edit by foreign id';
  n := bl_bulk_update(s, null, 'saas', null, '{"post_cents": null}', null);
  assert (select count(*) = 0 from bl_listings where owner_id = s and post_cents is not null), 'null stops offering';
  n := bl_bulk_delete(s, null, 'crypto', null);
  assert n = 2500 and (select count(*) = 2501 from bl_listings where owner_id = s), 'filter delete ' || n;

  -- market shows only verified, priced, active
  assert (select count(*) = 0 from bl_market), 'unverified is not public';
  update bl_listings set verified_at = now() where owner_id = s and url in ('https://site2.com/', 'https://new.com/');
  insert into rating_domains values ('site2.com', null, 31, null);
  assert (select count(*) = 1 and max(rating) = 31 from bl_market), 'verified and priced only';

  -- orders and money
  insert into bl_checkouts(buyer_id, amount_cents) values (b, 30000) returning id into c;
  insert into bl_orders(checkout_id, buyer_id, seller_id, listing_url, rel, turnaround_days, placement, price_cents, fee_cents, target_url, anchor)
    values (c, b, s, 'https://site2.com/', 'sponsored', 7, 'link', 10000, 2000, 'https://t.com/', 't') returning id into o1;
  insert into bl_orders(checkout_id, buyer_id, seller_id, listing_url, rel, turnaround_days, placement, price_cents, fee_cents, target_url, anchor)
    values (c, b, s, 'https://site4.com/', 'sponsored', 7, 'post', 20000, 4000, 'https://t.com/', 't') returning id into o2;
  assert not bl_release_order(o1, array['pending_payment'], 'x'), 'unpaid can never release';
  assert not bl_refund_order(o1, array['pending_payment'], 'x'), 'unpaid can never refund';
  assert bl_expire_checkout(c), 'expire';
  assert bl_settle_checkout(c, '{}') and not bl_settle_checkout(c, '{}'), 'late payment settles once';
  assert (select count(*) = 2 from bl_orders where status = 'paid' and due_at > now()), 'orders paid';
  assert not bl_release_order(o1, array['delivered'], 'x'), 'paid but undelivered never releases';
  update bl_orders set status = 'delivered' where id = o1;
  assert bl_release_order(o1, array['delivered'], 'ok') and not bl_release_order(o1, array['delivered','completed'], 'ok'), 'release once';
  assert not bl_refund_order(o1, array['completed'], 'x'), 'no refund after release';
  assert bl_refund_order(o2, array['paid'], 'declined') and not bl_refund_order(o2, array['paid','refunded'], 'x'), 'refund once';
  assert bl_balance(s) = 8000 and bl_balance(b) = 20000, 'balances';
  assert (select sum(amount_cents) = 30000 from bl_ledger), 'ledger equals cash in';

  -- pay from balance
  insert into bl_checkouts(buyer_id, amount_cents) values (b, 20001) returning id into c2;
  assert not bl_pay_from_balance(c2), 'cannot overspend';
  update bl_checkouts set amount_cents = 15000 where id = c2;
  assert bl_pay_from_balance(c2) and not bl_pay_from_balance(c2), 'balance spend once';
  assert bl_balance(b) = 5000, 'balance after spend';

  -- payouts
  assert not exists (select 1 from bl_request_payout(x, 'a', 'usdc_pol', 500)), 'nothing to withdraw';
  select * into r from bl_request_payout(s, '0xabc', 'usdc_pol', 500);
  assert r.cents = 8000 and bl_balance(s) = 0, 'payout reserves the balance';
  assert not exists (select 1 from bl_request_payout(s, '0xabc', 'usdc_pol', 500)), 'no double withdrawal';
  assert bl_fail_payout(r.new_payout, 'refused') and not bl_fail_payout(r.new_payout, 'x'), 'reversed once';
  assert bl_balance(s) = 8000, 'balance after reversal';
  begin
    insert into bl_orders(checkout_id, buyer_id, seller_id, listing_url, rel, turnaround_days, placement, price_cents, fee_cents, target_url, anchor)
      values (c, s, s, 'u', 'sponsored', 7, 'link', 1000, 200, 't', 't');
    assert false, 'self-deal allowed';
  exception when check_violation then null; end;
  assert not has_function_privilege('authenticated', 'bl_release_order(uuid,text[],text)', 'execute')
     and not has_function_privilege('anon', 'bl_balance(uuid)', 'execute')
     and not has_table_privilege('authenticated', 'bl_market', 'select'), 'service role only';
end $$;
rollback;
select 'backlink marketplace SQL: ok';
