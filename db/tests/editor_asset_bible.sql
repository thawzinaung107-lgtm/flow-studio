-- Exercise the actual defaults and checks without touching any customer rows.
begin;
create temporary table test_editor_assets (like public.editor_projects including defaults including constraints);
do $$
declare
  row_data test_editor_assets;
begin
  insert into test_editor_assets (user_id, style) values (gen_random_uuid(), 'educational')
    returning * into row_data;
  assert row_data.assets = '[]'::jsonb and row_data.script_draft is null;
  update test_editor_assets set assets = '[{"kind":"style"}]', script_draft = repeat('က', 20000);
  begin
    update test_editor_assets set assets = '{}';
    raise exception 'object accepted as an asset list';
  exception when check_violation then null;
  end;
  begin
    update test_editor_assets set assets = null;
    raise exception 'null asset list accepted';
  exception when not_null_violation then null;
  end;
  begin
    update test_editor_assets set script_draft = repeat('က', 20001);
    raise exception 'oversized script accepted';
  exception when check_violation then null;
  end;
end $$;

-- Run in an isolated database; every fixture is rolled back.
do $$
declare
  u uuid := gen_random_uuid();
  img uuid := gen_random_uuid();
  other_img uuid := gen_random_uuid();
  other_user uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (u);
  insert into public.video_inputs (id, user_id, path, mime, bytes, created_at) values
    (img, u, u::text || '/asset.jpg', 'image/jpeg', 10, now() - interval '2 days'),
    (other_img, other_user, other_user::text || '/other.jpg', 'image/jpeg', 10, now() - interval '2 days');
  insert into public.editor_projects (user_id, style, assets) values (u, 'educational',
    jsonb_build_array(jsonb_build_object('imageInputId', img), jsonb_build_object('imageInputId', other_img)));
  assert public.video_input_in_use(img), 'keep saved references';
  assert not public.video_input_in_use(other_img), 'cannot retain another owner''s uploads';
  assert not has_function_privilege('authenticated', 'public.video_input_in_use(uuid)', 'execute');
  update public.editor_projects set assets = '[]' where user_id = u;
  assert not public.video_input_in_use(img), 'release unlinked images';
end $$;
rollback;
