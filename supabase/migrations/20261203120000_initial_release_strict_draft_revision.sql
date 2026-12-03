-- Reject stale revisions regardless of client sequence.
-- Existing signatures, invoker/definer modes, search paths, ownership and ACLs are preserved.
-- No tables, roles, grants, policies or historical migrations are changed.
begin;

create or replace function public.apply_draft_frame_override(
  p_frame_id uuid,
  p_expected_revision integer,
  p_client_seq bigint,
  p_user_photo_id uuid,
  p_clear_photo boolean,
  p_crop_x numeric,
  p_crop_y numeric,
  p_crop_scale numeric,
  p_clear_crop boolean
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.album_draft_frames%rowtype;
  v_updated public.album_draft_frames%rowtype;
  v_version_id uuid;
begin
  update public.album_draft_frames
     set user_photo_id = case
           when p_clear_photo then null
           when p_user_photo_id is not null then p_user_photo_id
           else user_photo_id
         end,
         user_crop_x = case when p_clear_crop then null else coalesce(p_crop_x, user_crop_x) end,
         user_crop_y = case when p_clear_crop then null else coalesce(p_crop_y, user_crop_y) end,
         user_crop_scale = case when p_clear_crop then null else coalesce(p_crop_scale, user_crop_scale) end,
         client_seq = p_client_seq,
         revision = revision + 1
   where id = p_frame_id
     and (
       revision = p_expected_revision and client_seq <= p_client_seq
     )
  returning * into v_updated;

  if found then
    select draft_version_id into v_version_id
      from public.album_draft_spreads
     where id = v_updated.draft_spread_id;
    update public.album_draft_versions
       set status = case when status = 'ready' then 'editing' else status end,
           revision = revision + 1
     where id = v_version_id;
    return jsonb_build_object(
      'status', 'applied',
      'revision', v_updated.revision,
      'clientSeq', v_updated.client_seq
    );
  end if;

  select * into v_row from public.album_draft_frames where id = p_frame_id;
  if not found then
    return jsonb_build_object('status', 'missing');
  end if;
  if v_row.client_seq > p_client_seq then
    return jsonb_build_object('status', 'stale', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
  end if;
  return jsonb_build_object('status', 'conflict', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
end;
$$;

create or replace function public.apply_draft_spread_layout(
  p_spread_id uuid,
  p_expected_revision integer,
  p_client_seq bigint,
  p_user_layout_id text,
  p_reset boolean
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.album_draft_spreads%rowtype;
  v_updated public.album_draft_spreads%rowtype;
begin
  update public.album_draft_spreads
     set user_layout_id = case when p_reset then null else p_user_layout_id end,
         client_seq = p_client_seq,
         revision = revision + 1
   where id = p_spread_id
     and (
       revision = p_expected_revision and client_seq <= p_client_seq
     )
  returning * into v_updated;

  if found then
    update public.album_draft_versions
       set status = case when status = 'ready' then 'editing' else status end,
           revision = revision + 1
     where id = v_updated.draft_version_id;
    return jsonb_build_object(
      'status', 'applied',
      'revision', v_updated.revision,
      'clientSeq', v_updated.client_seq
    );
  end if;

  select * into v_row from public.album_draft_spreads where id = p_spread_id;
  if not found then
    return jsonb_build_object('status', 'missing');
  end if;
  if v_row.client_seq > p_client_seq then
    return jsonb_build_object('status', 'stale', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
  end if;
  return jsonb_build_object('status', 'conflict', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
end;
$$;

create or replace function public.apply_draft_cover_override(
  p_cover_id uuid,
  p_expected_revision integer,
  p_client_seq bigint,
  p_field text,
  p_reset boolean,
  p_text text,
  p_photo_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.album_draft_covers%rowtype;
  v_updated public.album_draft_covers%rowtype;
begin
  if p_field not in ('photo', 'title', 'subtitle', 'template', 'color') then
    raise exception '未対応の表紙項目です' using errcode = 'P0001';
  end if;

  update public.album_draft_covers
     set user_photo_id = case
           when p_field <> 'photo' then user_photo_id
           when p_reset then null
           else p_photo_id
         end,
         user_title = case
           when p_field <> 'title' then user_title
           when p_reset then null
           else p_text
         end,
         user_subtitle = case
           when p_field <> 'subtitle' then user_subtitle
           when p_reset then null
           else p_text
         end,
         user_template_id = case
           when p_field <> 'template' then user_template_id
           when p_reset then null
           else p_text
         end,
         user_color_id = case
           when p_field <> 'color' then user_color_id
           when p_reset then null
           else p_text
         end,
         client_seq = p_client_seq,
         revision = revision + 1
   where id = p_cover_id
     and (
       revision = p_expected_revision and client_seq <= p_client_seq
     )
  returning * into v_updated;

  if found then
    update public.album_draft_versions
       set status = case when status = 'ready' then 'editing' else status end,
           revision = revision + 1
     where id = v_updated.draft_version_id;
    return jsonb_build_object(
      'status', 'applied',
      'revision', v_updated.revision,
      'clientSeq', v_updated.client_seq
    );
  end if;

  select * into v_row from public.album_draft_covers where id = p_cover_id;
  if not found then
    return jsonb_build_object('status', 'missing');
  end if;
  if v_row.client_seq > p_client_seq then
    return jsonb_build_object('status', 'stale', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
  end if;
  return jsonb_build_object('status', 'conflict', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
end;
$$;

create or replace function public.apply_draft_text_override(
  p_spread_id uuid,
  p_slot_id text,
  p_kind text,
  p_expected_revision integer,
  p_client_seq bigint,
  p_mode text,
  p_user_text text,
  p_user_style_id text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.album_draft_text_elements%rowtype;
  v_updated public.album_draft_text_elements%rowtype;
  v_limit integer;
begin
  if p_slot_id not in ('top-left', 'top-center', 'bottom-left', 'bottom-center', 'margin-note', 'gutter-note') then
    raise exception 'このレイアウトには使えない位置です' using errcode = 'P0001';
  end if;
  if p_kind not in ('title', 'caption', 'date') then
    raise exception 'このレイアウトには使えない位置です' using errcode = 'P0001';
  end if;
  if (p_slot_id in ('top-left', 'top-center') and p_kind <> 'title')
    or (p_slot_id in ('bottom-left', 'bottom-center', 'gutter-note') and p_kind <> 'caption')
    or (p_slot_id = 'margin-note' and p_kind <> 'date') then
    raise exception 'このレイアウトには使えない位置です' using errcode = 'P0001';
  end if;
  if p_mode not in ('inherit', 'replace', 'hidden') then
    raise exception '未対応の表示です' using errcode = 'P0001';
  end if;
  if p_user_style_id is not null and p_user_style_id not in ('editorial', 'warm', 'handwritten', 'minimal') then
    raise exception '未対応の文字スタイルです' using errcode = 'P0001';
  end if;
  if p_user_text is not null and p_user_text ~ '[<>]' then
    raise exception 'テキストはプレーンテキストのみです' using errcode = 'P0001';
  end if;
  v_limit := case p_kind when 'title' then 40 when 'caption' then 80 else 24 end;
  if p_user_text is not null and char_length(p_user_text) > v_limit then
    raise exception '文字数が上限を超えています' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.album_draft_text_elements
   where draft_spread_id = p_spread_id
     and slot_id = p_slot_id;

  if not found then
    insert into public.album_draft_text_elements (
      draft_spread_id, slot_id, kind, ai_text, user_text, ai_style_id, user_style_id, override_mode, client_seq
    ) values (
      p_spread_id, p_slot_id, p_kind, null, p_user_text, 'editorial', p_user_style_id, p_mode, p_client_seq
    )
    returning * into v_updated;
  else
    update public.album_draft_text_elements
       set user_text = p_user_text,
           user_style_id = p_user_style_id,
           override_mode = p_mode,
           client_seq = p_client_seq,
           revision = revision + 1
     where id = v_row.id
       and (
         revision = p_expected_revision and client_seq <= p_client_seq
       )
    returning * into v_updated;
    if not found then
      if v_row.client_seq > p_client_seq then
        return jsonb_build_object('status', 'stale', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
      end if;
      return jsonb_build_object('status', 'conflict', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
    end if;
  end if;

  update public.album_draft_versions
     set status = case when status = 'ready' then 'editing' else status end,
         revision = revision + 1
   where id = (
     select s.draft_version_id from public.album_draft_spreads s where s.id = p_spread_id
   );

  return jsonb_build_object('status', 'applied', 'revision', v_updated.revision, 'clientSeq', v_updated.client_seq);
end;
$$;

create or replace function public.apply_draft_decoration_override(
  p_spread_id uuid,
  p_slot_id text,
  p_expected_revision integer,
  p_client_seq bigint,
  p_mode text,
  p_user_decoration_id text,
  p_user_scale_preset text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.album_draft_decorations%rowtype;
  v_updated public.album_draft_decorations%rowtype;
  v_visible integer;
  v_exists boolean;
begin
  if p_slot_id not in ('deco-top-left', 'deco-top-right', 'deco-bottom-left', 'deco-bottom-right') then
    raise exception 'このレイアウトには使えない位置です' using errcode = 'P0001';
  end if;
  if p_mode not in ('inherit', 'replace', 'hidden') then
    raise exception '未対応の表示です' using errcode = 'P0001';
  end if;
  if p_user_decoration_id is not null
    and p_user_decoration_id not in ('paw', 'heart', 'star', 'tape', 'leaf', 'flower', 'spark') then
    raise exception '未対応の装飾です' using errcode = 'P0001';
  end if;
  if p_user_scale_preset is not null and p_user_scale_preset not in ('small', 'medium') then
    raise exception '未対応の装飾です' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.album_draft_decorations
   where draft_spread_id = p_spread_id
     and slot_id = p_slot_id;
  v_exists := found;

  if p_mode <> 'hidden' and (
    (p_mode = 'replace' and p_user_decoration_id is not null)
    or (p_mode = 'inherit' and v_exists and v_row.ai_decoration_id is not null)
  ) then
    select count(*) into v_visible
      from public.album_draft_decorations d
     where d.draft_spread_id = p_spread_id
       and d.slot_id is distinct from p_slot_id
       and d.override_mode <> 'hidden'
       and (
         (d.override_mode = 'replace' and d.user_decoration_id is not null)
         or (d.override_mode = 'inherit' and d.ai_decoration_id is not null)
       );
    if v_visible >= 3 then
      raise exception '装飾は見開きあたり3つまでです' using errcode = 'P0001';
    end if;
  end if;

  if not v_exists then
    insert into public.album_draft_decorations (
      draft_spread_id, slot_id, ai_decoration_id, user_decoration_id, ai_scale_preset, user_scale_preset, override_mode, client_seq
    ) values (
      p_spread_id, p_slot_id, null, p_user_decoration_id, 'small', p_user_scale_preset, p_mode, p_client_seq
    )
    returning * into v_updated;
  else
    update public.album_draft_decorations
       set user_decoration_id = p_user_decoration_id,
           user_scale_preset = p_user_scale_preset,
           override_mode = p_mode,
           client_seq = p_client_seq,
           revision = revision + 1
     where id = v_row.id
       and (
         revision = p_expected_revision and client_seq <= p_client_seq
       )
    returning * into v_updated;
    if not found then
      if v_row.client_seq > p_client_seq then
        return jsonb_build_object('status', 'stale', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
      end if;
      return jsonb_build_object('status', 'conflict', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
    end if;
  end if;

  update public.album_draft_versions
     set status = case when status = 'ready' then 'editing' else status end,
         revision = revision + 1
   where id = (
     select s.draft_version_id from public.album_draft_spreads s where s.id = p_spread_id
   );

  return jsonb_build_object('status', 'applied', 'revision', v_updated.revision, 'clientSeq', v_updated.client_seq);
end;
$$;

create or replace function public.apply_draft_page_element_override(
  p_spread_id uuid,
  p_element_id uuid,
  p_expected_revision integer,
  p_client_seq bigint,
  p_element_type text,
  p_element_data jsonb,
  p_is_deleted boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_version_id uuid;
  v_row public.album_draft_page_elements%rowtype;
  v_x numeric;
  v_y numeric;
  v_width numeric;
  v_height numeric;
  v_rotation numeric;
  v_z_index numeric;
  v_text text;
begin
  if p_spread_id is null or p_element_id is null or p_client_seq is null or p_client_seq < 1
    or p_expected_revision is null or p_expected_revision < 0 or p_is_deleted is null
  then
    raise exception '要素の更新値が不正です' using errcode = 'P0001';
  end if;
  v_version_id := public.assert_editable_album_draft_spread(p_spread_id);
  perform 1 from public.album_draft_spreads where id = p_spread_id for update;

  if not p_is_deleted then
    if p_element_type is null or p_element_type not in ('text', 'stamp', 'decoration')
      or p_element_data is null or jsonb_typeof(p_element_data) <> 'object'
      or p_element_data->>'id' is distinct from p_element_id::text
      or p_element_data->>'type' is distinct from p_element_type
    then
      raise exception '要素の種類が不正です' using errcode = 'P0001';
    end if;
    if jsonb_typeof(p_element_data->'x') is distinct from 'number'
      or jsonb_typeof(p_element_data->'y') is distinct from 'number'
      or jsonb_typeof(p_element_data->'width') is distinct from 'number'
      or jsonb_typeof(p_element_data->'height') is distinct from 'number'
      or jsonb_typeof(p_element_data->'rotation') is distinct from 'number'
      or jsonb_typeof(p_element_data->'zIndex') is distinct from 'number'
    then
      raise exception '要素の位置が不正です' using errcode = 'P0001';
    end if;
    v_x := (p_element_data->>'x')::numeric;
    v_y := (p_element_data->>'y')::numeric;
    v_width := (p_element_data->>'width')::numeric;
    v_height := (p_element_data->>'height')::numeric;
    v_rotation := (p_element_data->>'rotation')::numeric;
    v_z_index := (p_element_data->>'zIndex')::numeric;
    if v_width < (case when p_element_type = 'text' then 0.08 else 0.035 end) or v_width > 0.96
      or v_height < (case when p_element_type = 'text' then 0.025 else 0.035 end) or v_height > 0.96
      or v_x < -v_width + 0.08 or v_x > 0.92
      or v_y < -v_height + 0.08 or v_y > 0.92
      or v_rotation < -180 or v_rotation > 180
      or v_z_index < -100 or v_z_index > 100 or trunc(v_z_index) <> v_z_index
    then
      raise exception '要素の範囲が不正です' using errcode = 'P0001';
    end if;
    if p_element_data->>'printTarget' is null or p_element_data->>'printTarget' not in ('print', 'digital-only') then
      raise exception '出力先が不正です' using errcode = 'P0001';
    end if;

    if p_element_type = 'text' then
      v_text := p_element_data->>'text';
      if v_text is null or char_length(v_text) = 0 or char_length(v_text) > 120 or replace(v_text, E'\n', '') ~ '[<>[:cntrl:]]'
        or p_element_data->>'fontId' is null or p_element_data->>'fontId' not in ('editorial', 'warm', 'handwritten', 'minimal')
        or jsonb_typeof(p_element_data->'fontSize') is distinct from 'number'
        or (p_element_data->>'fontSize')::numeric not between 10 and 48
        or jsonb_typeof(p_element_data->'bold') <> 'boolean'
        or p_element_data->>'align' is null or p_element_data->>'align' not in ('left', 'center', 'right')
        or p_element_data->>'colorId' is null or p_element_data->>'colorId' not in ('ink', 'terracotta', 'sage', 'sky', 'mustard', 'rose', 'white')
      then
        raise exception 'テキストの内容が不正です' using errcode = 'P0001';
      end if;
    elsif p_element_type = 'stamp' then
      if p_element_data->>'stampId' is null or p_element_data->>'stampId' not in ('paw', 'heart', 'star', 'sparkle', 'bone', 'fish', 'crown', 'birthday', 'first-time', 'outing', 'spring', 'summer', 'autumn', 'winter')
        or p_element_data->>'colorId' is null or p_element_data->>'colorId' not in ('ink', 'terracotta', 'sage', 'sky', 'mustard', 'rose', 'white')
      then
        raise exception 'スタンプが不正です' using errcode = 'P0001';
      end if;
    elsif p_element_data->>'decorationId' is null or p_element_data->>'decorationId' not in ('line', 'tape', 'corner', 'bubble', 'ribbon')
      or p_element_data->>'colorId' is null or p_element_data->>'colorId' not in ('ink', 'terracotta', 'sage', 'sky', 'mustard', 'rose', 'white')
    then
      raise exception '装飾が不正です' using errcode = 'P0001';
    end if;
  end if;

  select * into v_row
    from public.album_draft_page_elements
   where id = p_element_id and draft_spread_id = p_spread_id
   for update;

  if not found then
    if p_is_deleted then
      return jsonb_build_object('status', 'missing');
    end if;
    insert into public.album_draft_page_elements (
      id, draft_spread_id, element_type, element_data, client_seq
    ) values (
      p_element_id, p_spread_id, p_element_type, p_element_data, p_client_seq
    );
  else
    if v_row.client_seq > p_client_seq then
      return jsonb_build_object('status', 'stale', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
    end if;
    if v_row.revision <> p_expected_revision then
      return jsonb_build_object('status', 'conflict', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
    end if;
    update public.album_draft_page_elements
       set element_type = case when p_is_deleted then element_type else p_element_type end,
           element_data = case when p_is_deleted then element_data else p_element_data end,
           is_deleted = p_is_deleted,
           client_seq = p_client_seq,
           revision = revision + 1
     where id = p_element_id and draft_spread_id = p_spread_id;
  end if;

  update public.album_draft_versions set revision = revision + 1 where id = v_version_id;
  return jsonb_build_object('status', 'applied');
end;
$$;

create or replace function public.apply_draft_spread_background_override(
  p_spread_id uuid,
  p_page_side text,
  p_expected_revision integer,
  p_client_seq bigint,
  p_background_id text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_version_id uuid;
  v_row public.album_draft_spread_backgrounds%rowtype;
begin
  if p_spread_id is null or p_page_side is null or p_page_side not in ('left', 'right')
    or p_client_seq is null or p_client_seq < 1 or p_expected_revision is null or p_expected_revision < 0
    or (p_background_id is not null and p_background_id not in ('white', 'warm', 'gray', 'sage', 'sky', 'rose'))
  then
    raise exception 'ページ背景の更新値が不正です' using errcode = 'P0001';
  end if;
  v_version_id := public.assert_editable_album_draft_spread(p_spread_id);
  perform 1 from public.album_draft_spreads where id = p_spread_id for update;

  select * into v_row
    from public.album_draft_spread_backgrounds
   where draft_spread_id = p_spread_id and page_side = p_page_side
   for update;

  if not found then
    if p_background_id is null then
      return jsonb_build_object('status', 'applied');
    end if;
    insert into public.album_draft_spread_backgrounds (
      draft_spread_id, page_side, background_id, client_seq
    ) values (
      p_spread_id, p_page_side, p_background_id, p_client_seq
    );
  else
    if v_row.client_seq > p_client_seq then
      return jsonb_build_object('status', 'stale', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
    end if;
    if v_row.revision <> p_expected_revision then
      return jsonb_build_object('status', 'conflict', 'revision', v_row.revision, 'clientSeq', v_row.client_seq);
    end if;
    update public.album_draft_spread_backgrounds
       set background_id = p_background_id,
           client_seq = p_client_seq,
           revision = revision + 1
     where id = v_row.id;
  end if;

  update public.album_draft_versions set revision = revision + 1 where id = v_version_id;
  return jsonb_build_object('status', 'applied');
end;
$$;

commit;
