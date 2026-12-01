-- =====================================================================================================
-- Time's Up – Urbanisme & Territoires : moteur de jeu hébergé par Supabase (PostgreSQL)
-- =====================================================================================================
-- Principe : le navigateur (site statique sur GitHub Pages) n'a AUCUN accès direct aux tables.
-- Il appelle uniquement des fonctions publiques « tu_* » (RPC PostgREST) qui appliquent toutes les règles :
--   pioche unique, tours, scores, droits par rôle, chronomètre (horodatages serveur), confidentialité des cartes.
-- Les tables vivent dans le schéma privé « tu » (non exposé par l'API) avec RLS activée et aucun droit pour anon/authenticated.
-- Les erreurs « métier » sont renvoyées dans une enveloppe {ok:false,error:{code,message,status}} (et non en exception),
-- afin que les journaux d'échec et les fins de tour automatiques soient bien enregistrés.
-- Ce fichier est idempotent : on peut le rejouer pour mettre à jour les fonctions (les parties en cours sont conservées).
-- =====================================================================================================

create extension if not exists pgcrypto with schema extensions;
create schema if not exists tu;
revoke all on schema tu from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on schema tu from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on schema tu from authenticated; end if;
end $$;

-- ------------------------------------------------------------------------------------------ tables
create table if not exists tu.cards (
  id text primary key, ord int not null, term text not null unique,
  family_id text not null, family text not null, family_icon text not null,
  difficulty text not null, difficulty_label text not null, difficulty_rank int not null,
  definition text not null, example text not null, job text not null
);
create table if not exists tu.config (key text primary key, value text not null);
create table if not exists tu.games (
  code text primary key,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  started_at timestamptz, finished_at timestamptz,
  org_token text not null,
  tok1 text, tok2 text, seen1 timestamptz, seen2 timestamptz, org_seen timestamptz,
  phase text not null default 'lobby', round int not null default 0, turns_played int not null default 0,
  active_team int not null default 1, last_turn_team int,
  turn_id int not null default 0, turn_ends_at timestamptz, paused_remaining_ms int,
  card_seq int not null default 0, deck text[] not null default '{}', passed text[] not null default '{}',
  turn_seconds int not null default 45, turns_per_round int[] not null default '{10,8,8}',
  debrief jsonb not null default '{"selected":null,"focus":0,"tv":false}'
);
create table if not exists tu.turns (
  game text not null references tu.games(code) on delete cascade, turn_id int not null, round int not null, team int not null,
  started_at timestamptz not null, ended_at timestamptz, ended_reason text, found_count int not null default 0, passed_count int not null default 0,
  primary key (game, turn_id)
);
create table if not exists tu.found (
  id bigserial primary key, game text not null references tu.games(code) on delete cascade,
  round int not null, turn_id int not null, team int not null, card_id text not null references tu.cards(id), at timestamptz not null default clock_timestamp(),
  unique (game, round, card_id)                      -- une carte ne peut pas être trouvée deux fois dans une manche
);
create table if not exists tu.events (
  id bigserial primary key, game text not null references tu.games(code) on delete cascade, at timestamptz not null default clock_timestamp(), type text not null, payload jsonb
);
create table if not exists tu.tv_seen (game text not null references tu.games(code) on delete cascade, device text not null, seen timestamptz not null, primary key (game, device));
create table if not exists tu.attempts (id bigserial primary key, ip text not null, kind text not null, at timestamptz not null default clock_timestamp());
create index if not exists attempts_idx on tu.attempts (ip, kind, at);
create index if not exists events_idx on tu.events (game, id desc);

alter table tu.cards enable row level security;   alter table tu.config enable row level security;
alter table tu.games enable row level security;   alter table tu.turns enable row level security;
alter table tu.found enable row level security;   alter table tu.events enable row level security;
alter table tu.tv_seen enable row level security; alter table tu.attempts enable row level security;

-- ------------------------------------------------------------------------------------------ utilitaires
create or replace function tu.now_ms() returns bigint language sql volatile as $$ select (extract(epoch from clock_timestamp()) * 1000)::bigint $$;
create or replace function tu.ms(t timestamptz) returns bigint language sql immutable as $$ select (extract(epoch from t) * 1000)::bigint $$;
create or replace function tu.fail(p_code text, p_msg text, p_status int default 400) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'error', jsonb_build_object('code', p_code, 'message', p_msg, 'status', p_status)) $$;

create or replace function tu.client_ip() returns text language plpgsql stable as $$
declare h json;
begin
  begin h := nullif(current_setting('request.headers', true), '')::json; exception when others then h := null; end;
  return coalesce(nullif(trim(h->>'cf-connecting-ip'), ''), nullif(trim(split_part(coalesce(h->>'x-forwarded-for', ''), ',', 1)), ''), 'local');
end $$;

-- limitation par ÉCHECS (mauvais mot de passe, mauvais code, jeton périmé) : les succès ne comptent jamais
create or replace function tu.blocked(p_kind text, p_limit int, p_window interval) returns boolean language sql volatile as $$
  select count(*) >= p_limit from tu.attempts where ip = tu.client_ip() and kind = p_kind and at > clock_timestamp() - p_window $$;
create or replace function tu.record_fail(p_kind text) returns void language plpgsql volatile as $$
begin
  insert into tu.attempts (ip, kind) values (tu.client_ip(), p_kind);
  if random() < 0.05 then delete from tu.attempts where at < clock_timestamp() - interval '2 hours'; end if;
end $$;
create or replace function tu.too_many() returns jsonb language sql immutable as $$ select tu.fail('too_many', 'Trop de tentatives. Patientez quelques minutes avant de réessayer.', 429) $$;

create or replace function tu.token() returns text language sql volatile as $$
  select translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/=', '-_') $$;

create or replace function tu.event(p_game text, p_type text, p_payload jsonb default null) returns void language sql volatile as $$
  insert into tu.events (game, type, payload) values (p_game, p_type, p_payload) $$;

create or replace function tu.rounds_titles() returns text[] language sql immutable as $$ select array['Description libre', 'Un seul mot', 'Mime'] $$;
create or replace function tu.card_count() returns int language sql stable as $$ select count(*)::int from tu.cards $$;

-- ------------------------------------------------------------------------------------------ réglages
create or replace function tu.normalize_settings(p_in jsonb, p_seconds int, p_turns int[], out ok boolean, out err jsonb, out seconds int, out turns int[])
language plpgsql immutable as $$
declare v numeric; i int; arr jsonb;
begin
  ok := true; seconds := p_seconds; turns := p_turns;
  if p_in ? 'turnSeconds' then
    if jsonb_typeof(p_in->'turnSeconds') <> 'number' then ok := false; err := tu.fail('invalid_settings', 'La durée d''un tour doit être comprise entre 5 et 300 secondes.'); return; end if;
    v := (p_in->>'turnSeconds')::numeric;
    if v <> trunc(v) or v < 5 or v > 300 then ok := false; err := tu.fail('invalid_settings', 'La durée d''un tour doit être comprise entre 5 et 300 secondes.'); return; end if;
    seconds := v::int;
  end if;
  if p_in ? 'turnsPerRound' then
    arr := p_in->'turnsPerRound';
    if jsonb_typeof(arr) <> 'array' or jsonb_array_length(arr) <> 3 then ok := false; err := tu.fail('invalid_settings', 'Il faut indiquer un nombre de tours pour chacune des 3 manches.'); return; end if;
    for i in 0..2 loop
      if jsonb_typeof(arr->i) <> 'number' then ok := false; err := tu.fail('invalid_settings', 'Le nombre de tours par manche doit être compris entre 1 et 40.'); return; end if;
      v := (arr->>i)::numeric;
      if v <> trunc(v) or v < 1 or v > 40 then ok := false; err := tu.fail('invalid_settings', 'Le nombre de tours par manche doit être compris entre 1 et 40.'); return; end if;
      turns[i + 1] := v::int;
    end loop;
  end if;
end $$;

-- ------------------------------------------------------------------------------------------ moteur interne
create or replace function tu.save(g tu.games) returns void language sql volatile as $$
  update tu.games t set updated_at = clock_timestamp(), started_at = g.started_at, finished_at = g.finished_at,
    tok1 = g.tok1, tok2 = g.tok2, phase = g.phase, round = g.round, turns_played = g.turns_played, active_team = g.active_team,
    last_turn_team = g.last_turn_team, turn_id = g.turn_id, turn_ends_at = g.turn_ends_at, paused_remaining_ms = g.paused_remaining_ms,
    card_seq = g.card_seq, deck = g.deck, passed = g.passed, turn_seconds = g.turn_seconds, turns_per_round = g.turns_per_round, debrief = g.debrief
  where t.code = g.code $$;

create or replace function tu.enter_round(g tu.games, n int) returns tu.games language plpgsql volatile as $$
begin
  g.round := n; g.turns_played := 0;
  select array_agg(id order by random()) into g.deck from tu.cards;      -- les 40 cartes, ordre aléatoire neuf
  g.passed := '{}'; g.card_seq := g.card_seq + 1; g.phase := 'round_intro';
  perform tu.event(g.code, 'round_entered', jsonb_build_object('round', n));
  return g;
end $$;

create or replace function tu.end_turn(g tu.games, p_reason text) returns tu.games language plpgsql volatile as $$
declare lim int;
begin
  if g.phase not in ('turn_running', 'paused') then return g; end if;
  update tu.turns set ended_at = clock_timestamp(), ended_reason = p_reason where game = g.code and turn_id = g.turn_id;
  g.turns_played := g.turns_played + 1; g.last_turn_team := g.active_team; g.turn_ends_at := null; g.paused_remaining_ms := null;
  g.card_seq := g.card_seq + 1;
  perform tu.event(g.code, 'turn_ended', jsonb_build_object('turnId', g.turn_id, 'team', g.active_team, 'reason', p_reason));
  g.active_team := 3 - g.active_team;
  lim := g.turns_per_round[g.round];
  g.phase := case when coalesce(array_length(g.deck, 1), 0) = 0 or g.turns_played >= lim then 'round_end' else 'turn_ready' end;
  return g;
end $$;

create or replace function tu.default_debrief(p_game text) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(id order by rn, fam_ord), '[]'::jsonb) from (
    select id, rn, fam_ord from (
      select c.id, row_number() over (partition by c.family_id order by c.difficulty_rank desc, c.ord) as rn,
             min(c.ord) over (partition by c.family_id) as fam_ord
      from tu.cards c where c.id in (select card_id from tu.found where game = p_game)
    ) x order by rn, fam_ord limit 8
  ) y $$;

create or replace function tu.finish_game(g tu.games, p_reason text) returns tu.games language plpgsql volatile as $$
begin
  if g.phase in ('turn_running', 'paused') then
    update tu.turns set ended_at = clock_timestamp(), ended_reason = p_reason where game = g.code and turn_id = g.turn_id;
    g.turn_ends_at := null; g.paused_remaining_ms := null;
  end if;
  g.phase := 'finished'; g.finished_at := clock_timestamp(); g.card_seq := g.card_seq + 1;
  if g.debrief->'selected' is null or jsonb_typeof(g.debrief->'selected') = 'null' then
    g.debrief := jsonb_build_object('selected', tu.default_debrief(g.code), 'focus', 0, 'tv', false);
  end if;
  perform tu.event(g.code, 'game_finished', jsonb_build_object('reason', p_reason));
  return g;
end $$;

-- termine le tour si le temps est écoulé (appelé avant chaque lecture et chaque action : aucun minuteur serveur nécessaire)
create or replace function tu.tick(g tu.games) returns tu.games language plpgsql volatile as $$
begin
  if g.phase = 'turn_running' and g.turn_ends_at is not null and clock_timestamp() >= g.turn_ends_at then
    g := tu.end_turn(g, 'timeout');
    perform tu.save(g);
  end if;
  return g;
end $$;

-- ------------------------------------------------------------------------------------------ projections (vues par rôle)
create or replace function tu.scores(p_game text) returns jsonb language sql stable as $$
  select jsonb_build_object(
    '1', jsonb_build_object('total', coalesce(sum(n) filter (where team = 1), 0), 'rounds', jsonb_build_array(
      coalesce(sum(n) filter (where team = 1 and round = 1), 0), coalesce(sum(n) filter (where team = 1 and round = 2), 0), coalesce(sum(n) filter (where team = 1 and round = 3), 0))),
    '2', jsonb_build_object('total', coalesce(sum(n) filter (where team = 2), 0), 'rounds', jsonb_build_array(
      coalesce(sum(n) filter (where team = 2 and round = 1), 0), coalesce(sum(n) filter (where team = 2 and round = 2), 0), coalesce(sum(n) filter (where team = 2 and round = 3), 0))))
  from (select round, team, count(*)::int n from tu.found where game = p_game group by round, team) s $$;

create or replace function tu.rounds_json(p_game text) returns jsonb language sql stable as $$
  select jsonb_agg(jsonb_build_object(
    'round', r, 'title', (tu.rounds_titles())[r],
    'found', jsonb_build_object('1', f1, '2', f2), 'total', f1 + f2,
    'turns', t.n, 'passes', t.p, 'played', t.n > 0) order by r)
  from generate_series(1, 3) r
  cross join lateral (select count(*) filter (where team = 1)::int f1, count(*) filter (where team = 2)::int f2 from tu.found where game = p_game and round = r) f
  cross join lateral (select count(*)::int n, coalesce(sum(passed_count), 0)::int p from tu.turns where game = p_game and round = r and ended_at is not null) t $$;

create or replace function tu.last_turn(p_game text) returns jsonb language sql stable as $$
  select jsonb_build_object('turnId', t.turn_id, 'round', t.round, 'team', t.team, 'reason', t.ended_reason, 'passed', t.passed_count,
    'found', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'term', c.term) order by f.id) from tu.found f join tu.cards c on c.id = f.card_id
                       where f.game = p_game and f.turn_id = t.turn_id), '[]'::jsonb))
  from tu.turns t where t.game = p_game and t.ended_at is not null order by t.turn_id desc limit 1 $$;

create or replace function tu.card_full(p_id text) returns jsonb language sql stable as $$
  select jsonb_build_object('id', id, 'term', term, 'family', family, 'familyIcon', family_icon, 'difficulty', difficulty,
    'difficultyLabel', difficulty_label, 'definition', definition, 'example', example, 'job', job) from tu.cards where id = p_id $$;

create or replace function tu.presence(g tu.games) returns jsonb language sql stable as $$
  select jsonb_build_object('1', coalesce(g.seen1 > clock_timestamp() - interval '6 seconds', false),
    '2', coalesce(g.seen2 > clock_timestamp() - interval '6 seconds', false),
    'organizer', coalesce(g.org_seen > clock_timestamp() - interval '6 seconds', false),
    'tv', (select count(*)::int from tu.tv_seen where game = g.code and seen > clock_timestamp() - interval '8 seconds')) $$;

create or replace function tu.base_view(g tu.games, p_public boolean) returns jsonb language plpgsql stable as $$
declare running boolean := g.phase = 'turn_running'; lim int := case when g.round > 0 then g.turns_per_round[g.round] else 0 end;
  now_ms bigint := tu.now_ms(); pres jsonb := tu.presence(g); remaining jsonb; v jsonb; found_in_round int := tu.card_count() - coalesce(array_length(g.deck, 1), 0);
begin
  remaining := case when running then to_jsonb(greatest(0, tu.ms(g.turn_ends_at) - now_ms))
                    when g.phase = 'paused' then to_jsonb(g.paused_remaining_ms)
                    when g.phase = 'turn_ready' then to_jsonb(g.turn_seconds * 1000) else 'null'::jsonb end;
  v := jsonb_build_object('v', 1, 'serverNow', now_ms, 'code', g.code, 'phase', g.phase, 'round', g.round,
    'settings', jsonb_build_object('turnSeconds', g.turn_seconds, 'turnsPerRound', to_jsonb(g.turns_per_round)),
    'teams', jsonb_build_array(
      jsonb_build_object('team', 1, 'joined', g.tok1 is not null, 'connected', (pres->>'1')::boolean),
      jsonb_build_object('team', 2, 'joined', g.tok2 is not null, 'connected', (pres->>'2')::boolean)),
    'active', jsonb_build_object('team', g.active_team, 'turnSeconds', g.turn_seconds, 'turnsTotal', lim,
      'turnNo', case when g.phase = 'turn_ready' or g.phase in ('turn_running', 'paused') then g.turns_played + 1 else g.turns_played end,
      'endsAt', case when running then to_jsonb(tu.ms(g.turn_ends_at)) else 'null'::jsonb end, 'remainingMs', remaining),
    'scores', tu.scores(g.code));
  if not p_public then
    v := jsonb_set(v, '{active,turnId}', to_jsonb(g.turn_id));
    v := v || jsonb_build_object('pile', jsonb_build_object('remaining', coalesce(array_length(g.deck, 1), 0), 'total', tu.card_count(),
      'foundInRound', found_in_round, 'passedInRound', coalesce(array_length(g.passed, 1), 0)));
  else
    v := v || jsonb_build_object('role', 'tv', 'pile', jsonb_build_object('foundInRound', found_in_round, 'total', tu.card_count()));
  end if;
  return v;
end $$;

create or replace function tu.result_json(g tu.games) returns jsonb language sql stable as $$
  with s as (select (tu.scores(g.code)->'1'->>'total')::int t1, (tu.scores(g.code)->'2'->>'total')::int t2)
  select jsonb_build_object('totals', jsonb_build_object('1', t1, '2', t2), 'winner', case when t1 = t2 then null when t1 > t2 then 1 else 2 end,
    'draw', t1 = t2, 'cardsFound', t1 + t2) from s $$;

create or replace function tu.project_tv(g tu.games) returns jsonb language plpgsql stable as $$
declare v jsonb := tu.base_view(g, true); lt jsonb; sel jsonb; cid text; c jsonb;
begin
  v := v || jsonb_build_object('role', 'tv');
  if g.phase = 'turn_ready' then
    lt := tu.last_turn(g.code);
    if lt is not null and (lt->>'round')::int = g.round then
      v := v || jsonb_build_object('lastTurn', jsonb_build_object('team', lt->'team', 'passed', lt->'passed',
        'found', (select coalesce(jsonb_agg(jsonb_build_object('term', f->>'term')), '[]'::jsonb) from jsonb_array_elements(lt->'found') f)));
    else v := v || jsonb_build_object('lastTurn', null); end if;
  else v := v || jsonb_build_object('lastTurn', null); end if;
  if g.phase in ('round_end', 'finished') then v := v || jsonb_build_object('rounds', tu.rounds_json(g.code)); end if;
  if g.phase = 'finished' then
    v := v || jsonb_build_object('result', tu.result_json(g));
    sel := coalesce(g.debrief->'selected', '[]'::jsonb);
    c := null;
    if (g.debrief->>'tv')::boolean then
      cid := sel->>((g.debrief->>'focus')::int);
      if cid is not null then c := tu.card_full(cid); end if;
    end if;
    v := v || jsonb_build_object('debrief', jsonb_build_object('visible', c is not null, 'index', (g.debrief->>'focus')::int, 'total', jsonb_array_length(sel),
      'card', case when c is null then null else jsonb_build_object('term', c->'term', 'family', c->'family', 'familyIcon', c->'familyIcon',
        'difficultyLabel', c->'difficultyLabel', 'definition', c->'definition', 'example', c->'example', 'job', c->'job') end));
  end if;
  return v;
end $$;

create or replace function tu.project(g tu.games, p_role text, p_team int) returns jsonb language plpgsql stable as $$
declare v jsonb := tu.base_view(g, false); lt jsonb; c tu.cards; sel jsonb; disc text[]; head tu.cards; ts jsonb;
begin
  v := v || jsonb_build_object('me', case when p_role = 'organizer' then jsonb_build_object('role', 'organizer') else jsonb_build_object('role', 'team', 'team', p_team) end);
  lt := tu.last_turn(g.code);
  if p_role = 'organizer' then v := v || jsonb_build_object('lastTurn', lt);
  elsif lt is not null and g.phase in ('turn_ready', 'round_end') and (lt->>'round')::int = g.round then v := v || jsonb_build_object('lastTurn', lt);
  else v := v || jsonb_build_object('lastTurn', null); end if;
  if g.phase in ('round_end', 'finished') or p_role = 'organizer' then v := v || jsonb_build_object('rounds', tu.rounds_json(g.code)); end if;

  -- LA carte active n'est transmise qu'au téléphone de l'équipe dont c'est le tour, et seulement pendant le tour.
  if p_role = 'team' and p_team = g.active_team and g.phase = 'turn_running' and coalesce(array_length(g.deck, 1), 0) > 0 then
    select * into c from tu.cards where id = g.deck[1];
    v := v || jsonb_build_object('card', jsonb_build_object('seq', g.card_seq, 'term', c.term, 'family', c.family, 'familyIcon', c.family_icon,
      'difficulty', c.difficulty, 'difficultyLabel', c.difficulty_label));
  end if;

  if g.phase = 'finished' then
    ts := tu.rounds_json(g.code);
    v := v || jsonb_build_object('result', tu.result_json(g) || jsonb_build_object(
      'distinctFound', (select count(distinct card_id) from tu.found where game = g.code),
      'passes', (select coalesce(sum((r->>'passes')::int), 0) from jsonb_array_elements(ts) r),
      'turns', (select coalesce(sum((r->>'turns')::int), 0) from jsonb_array_elements(ts) r)));
    sel := coalesce(g.debrief->'selected', '[]'::jsonb);
    v := v || jsonb_build_object('debrief', jsonb_build_object('focus', (g.debrief->>'focus')::int,
      'cards', (select coalesce(jsonb_agg(tu.card_full(x) order by ord), '[]'::jsonb) from jsonb_array_elements_text(sel) with ordinality as e(x, ord))));
  end if;

  if p_role = 'organizer' then
    select * into head from tu.cards where id = g.deck[1] and g.phase in ('round_intro', 'turn_ready', 'turn_running', 'paused');
    v := v || jsonb_build_object('admin', jsonb_build_object(
      'createdAt', tu.ms(g.created_at), 'startedAt', tu.ms(g.started_at), 'finishedAt', tu.ms(g.finished_at),
      'agendaMinutes', jsonb_build_object('accueil', 3, 'manche1', 8, 'manche2', 6, 'manche3', 6, 'debrief', 7),
      'organizerConnected', coalesce(g.org_seen > clock_timestamp() - interval '6 seconds', false),
      'tvCount', (tu.presence(g)->>'tv')::int, 'debriefTv', (g.debrief->>'tv')::boolean,
      'peek', case when head.id is null then null else jsonb_build_object('term', head.term, 'family', head.family, 'difficultyLabel', head.difficulty_label) end,
      'found', (select coalesce(jsonb_agg(jsonb_build_object('round', f.round, 'turnId', f.turn_id, 'team', f.team, 'id', c2.id, 'term', c2.term, 'family', c2.family) order by f.id), '[]'::jsonb)
                from tu.found f join tu.cards c2 on c2.id = f.card_id where f.game = g.code),
      'events', (select coalesce(jsonb_agg(jsonb_build_object('ts', tu.ms(e.at), 'type', e.type, 'payload', e.payload) order by e.id desc), '[]'::jsonb)
                 from (select * from tu.events where game = g.code order by id desc limit 12) e)));
    if g.phase = 'finished' then
      select array_agg(distinct card_id) into disc from tu.found where game = g.code;
      v := jsonb_set(v, '{admin,catalog}', (select jsonb_agg(jsonb_build_object('id', c3.id, 'term', c3.term, 'family', c3.family, 'familyId', c3.family_id,
        'difficulty', c3.difficulty, 'difficultyLabel', c3.difficulty_label, 'discovered', c3.id = any(coalesce(disc, '{}'))) order by c3.ord) from tu.cards c3));
      v := jsonb_set(v, '{admin,selectedIds}', coalesce(g.debrief->'selected', '[]'::jsonb));
    end if;
  end if;
  return v;
end $$;

-- ------------------------------------------------------------------------------------------ authentification
-- retourne role ('organizer' | 'team' | null) et équipe
create or replace function tu.who(g tu.games, p_token text, out role text, out team int) language plpgsql immutable as $$
begin
  role := null; team := null;
  if p_token is null or p_token = '' then return; end if;
  if p_token = g.org_token then role := 'organizer';
  elsif g.tok1 is not null and p_token = g.tok1 then role := 'team'; team := 1;
  elsif g.tok2 is not null and p_token = g.tok2 then role := 'team'; team := 2; end if;
end $$;

create or replace function tu.touch(g tu.games, p_role text, p_team int) returns void language plpgsql volatile as $$
begin
  if p_role = 'organizer' and (g.org_seen is null or g.org_seen < clock_timestamp() - interval '2 seconds') then update tu.games set org_seen = clock_timestamp() where code = g.code;
  elsif p_role = 'team' and p_team = 1 and (g.seen1 is null or g.seen1 < clock_timestamp() - interval '2 seconds') then update tu.games set seen1 = clock_timestamp() where code = g.code;
  elsif p_role = 'team' and p_team = 2 and (g.seen2 is null or g.seen2 < clock_timestamp() - interval '2 seconds') then update tu.games set seen2 = clock_timestamp() where code = g.code; end if;
end $$;

-- ====================================================================================================
-- API PUBLIQUE (RPC) – seules fonctions appelables depuis le navigateur
-- ====================================================================================================
create or replace function public.tu_time() returns jsonb language sql volatile security definer set search_path = tu, public, extensions as $$
  select jsonb_build_object('ok', true, 'now', tu.now_ms()) $$;

create or replace function public.tu_health() returns jsonb language sql volatile security definer set search_path = tu, public, extensions as $$
  select jsonb_build_object('ok', true, 'cards', (select count(*) from tu.cards), 'passwordSet', exists (select 1 from tu.config where key = 'organizer_password'),
    'time', tu.now_ms()) $$;

-- Définit le mot de passe organisateur : À EXÉCUTER VOUS-MÊME dans l'éditeur SQL (jamais depuis le site). Voir DEPLOIEMENT_SUPABASE.md.
create or replace function tu.set_password(p_password text) returns void language plpgsql volatile as $$
begin
  if length(coalesce(p_password, '')) < 8 then raise exception 'Mot de passe trop court (8 caractères minimum)'; end if;
  insert into tu.config (key, value) values ('organizer_password', extensions.crypt(p_password, extensions.gen_salt('bf', 10)))
  on conflict (key) do update set value = excluded.value;
end $$;

create or replace function tu.password_ok(p_password text) returns boolean language sql volatile as $$
  select exists (select 1 from tu.config where key = 'organizer_password' and value = extensions.crypt(coalesce(p_password, ''), value)) $$;

create or replace function public.tu_create_game(p_password text, p_settings jsonb default '{}')
returns jsonb language plpgsql volatile security definer set search_path = tu, public, extensions as $$
declare ns record; gcode text; alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; i int; tries int := 0; tok text;
begin
  if tu.blocked('password', 10, interval '10 minutes') then return tu.too_many(); end if;
  if not exists (select 1 from tu.config where key = 'organizer_password') then
    return tu.fail('not_configured', 'Le mot de passe organisateur n''est pas encore défini côté Supabase (voir DEPLOIEMENT_SUPABASE.md).', 503);
  end if;
  if not tu.password_ok(p_password) then perform tu.record_fail('password'); return tu.fail('bad_password', 'Mot de passe organisateur incorrect.', 401); end if;
  if tu.blocked('create', 30, interval '10 minutes') then return tu.too_many(); end if;
  select * into ns from tu.normalize_settings(coalesce(p_settings, '{}'), 45, array[10, 8, 8]);
  if not ns.ok then return ns.err; end if;
  loop
    gcode := '';
    for i in 1..5 loop gcode := gcode || substr(alphabet, 1 + floor(random() * 32)::int, 1); end loop;
    exit when not exists (select 1 from tu.games where tu.games.code = gcode);
    tries := tries + 1; if tries > 200 then return tu.fail('code_exhausted', 'Impossible de générer un code unique.', 500); end if;
  end loop;
  tok := tu.token();
  insert into tu.games (code, org_token, turn_seconds, turns_per_round) values (gcode, tok, ns.seconds, ns.turns);
  insert into tu.attempts (ip, kind) values (tu.client_ip(), 'create');
  perform tu.event(gcode, 'game_created', jsonb_build_object('turnSeconds', ns.seconds, 'turnsPerRound', to_jsonb(ns.turns)));
  return jsonb_build_object('ok', true, 'code', gcode, 'organizerToken', tok);
end $$;

create or replace function public.tu_exists(p_code text) returns jsonb language plpgsql volatile security definer set search_path = tu, public, extensions as $$
declare g tu.games;
begin
  if tu.blocked('code', 60, interval '10 minutes') then return tu.too_many(); end if;
  select * into g from tu.games where code = upper(p_code);
  if not found then perform tu.record_fail('code'); return tu.fail('not_found', 'Cette partie n''existe pas. Vérifiez le code.', 404); end if;
  return jsonb_build_object('ok', true, 'code', g.code, 'phase', g.phase, 'teams', jsonb_build_object('1', jsonb_build_object('taken', g.tok1 is not null), '2', jsonb_build_object('taken', g.tok2 is not null)));
end $$;

create or replace function public.tu_join(p_code text, p_team int, p_token text default null) returns jsonb
language plpgsql volatile security definer set search_path = tu, public, extensions as $$
declare g tu.games; tk text; slot text; both_taken boolean;
begin
  if tu.blocked('code', 60, interval '10 minutes') then return tu.too_many(); end if;
  select * into g from tu.games where code = upper(p_code) for update;
  if not found then perform tu.record_fail('code'); return tu.fail('not_found', 'Cette partie n''existe pas. Vérifiez le code.', 404); end if;
  if p_team is null or p_team not in (1, 2) then return tu.fail('bad_request', 'Choisissez l''équipe 1 ou l''équipe 2.'); end if;
  slot := case p_team when 1 then g.tok1 else g.tok2 end;
  if slot is not null then
    if p_token is not null and p_token = slot then return jsonb_build_object('ok', true, 'token', slot, 'team', p_team, 'reconnected', true); end if;
    both_taken := g.tok1 is not null and g.tok2 is not null;
    return tu.fail(case when both_taken then 'game_full' else 'team_taken' end,
      case when both_taken then 'Les deux équipes sont déjà connectées. Demandez à l''organisateur de libérer une place.'
           else format('L''équipe %s est déjà connectée sur un autre téléphone.', p_team) end, 409);
  end if;
  tk := tu.token();
  if p_team = 1 then update tu.games set tok1 = tk, seen1 = clock_timestamp(), updated_at = clock_timestamp() where code = g.code;
  else update tu.games set tok2 = tk, seen2 = clock_timestamp(), updated_at = clock_timestamp() where code = g.code; end if;
  perform tu.event(g.code, 'team_joined', jsonb_build_object('team', p_team));
  return jsonb_build_object('ok', true, 'token', tk, 'team', p_team, 'reconnected', false);
end $$;

create or replace function public.tu_login(p_code text, p_password text) returns jsonb
language plpgsql volatile security definer set search_path = tu, public, extensions as $$
declare g tu.games;
begin
  if tu.blocked('password', 10, interval '10 minutes') then return tu.too_many(); end if;
  select * into g from tu.games where code = upper(p_code);
  if not found then perform tu.record_fail('code'); return tu.fail('not_found', 'Cette partie n''existe pas. Vérifiez le code.', 404); end if;
  if not tu.password_ok(p_password) then perform tu.record_fail('password'); return tu.fail('bad_password', 'Mot de passe organisateur incorrect.', 401); end if;
  return jsonb_build_object('ok', true, 'organizerToken', g.org_token);
end $$;

create or replace function public.tu_state(p_code text, p_token text) returns jsonb
language plpgsql volatile security definer set search_path = tu, public, extensions as $$
declare g tu.games; w record;
begin
  if tu.blocked('token', 200, interval '10 minutes') then return tu.too_many(); end if;
  select * into g from tu.games where code = upper(p_code) for update;
  if not found then perform tu.record_fail('code'); return tu.fail('not_found', 'Cette partie n''existe pas. Vérifiez le code.', 404); end if;
  select * into w from tu.who(g, p_token);
  if w.role is null then perform tu.record_fail('token'); return tu.fail('unauthorized', 'Session invalide ou expirée.', 401); end if;
  g := tu.tick(g);
  perform tu.touch(g, w.role, w.team);
  select * into g from tu.games where code = g.code;
  return jsonb_build_object('ok', true, 'view', tu.project(g, w.role, w.team));
end $$;

create or replace function public.tu_tv_state(p_code text, p_device text default null) returns jsonb
language plpgsql volatile security definer set search_path = tu, public, extensions as $$
declare g tu.games; dev text := left(coalesce(nullif(p_device, ''), tu.client_ip()), 40);
begin
  if tu.blocked('code', 60, interval '10 minutes') then return tu.too_many(); end if;
  select * into g from tu.games where code = upper(p_code) for update;
  if not found then perform tu.record_fail('code'); return tu.fail('not_found', 'Cette partie n''existe pas. Vérifiez le code.', 404); end if;
  g := tu.tick(g);
  if (select count(*) from tu.tv_seen where game = g.code and seen > clock_timestamp() - interval '8 seconds' and device <> dev) >= 20 then
    return tu.fail('too_many_tv', 'Trop d''écrans TV sont déjà connectés à cette partie.', 429);
  end if;
  insert into tu.tv_seen (game, device, seen) values (g.code, dev, clock_timestamp()) on conflict (game, device) do update set seen = excluded.seen;
  delete from tu.tv_seen where game = g.code and seen < clock_timestamp() - interval '1 hour';
  return jsonb_build_object('ok', true, 'view', tu.project_tv(g));
end $$;

create or replace function public.tu_action(p_code text, p_token text, p_type text, p_payload jsonb default '{}') returns jsonb
language plpgsql volatile security definer set search_path = tu, public, extensions as $$
declare g tu.games; w record; was_playing boolean; ns record; t int; seq_ok boolean; card_id text; sel jsonb; f int; n int; ids jsonb; pl jsonb := coalesce(p_payload, '{}');
begin
  if tu.blocked('token', 200, interval '10 minutes') then return tu.too_many(); end if;
  select * into g from tu.games where code = upper(p_code) for update;
  if not found then perform tu.record_fail('code'); return tu.fail('not_found', 'Cette partie n''existe pas. Vérifiez le code.', 404); end if;
  select * into w from tu.who(g, p_token);
  if w.role is null then perform tu.record_fail('token'); return tu.fail('unauthorized', 'Session invalide ou expirée.', 401); end if;

  was_playing := g.phase = 'turn_running' and w.role = 'team' and w.team = g.active_team;
  g := tu.tick(g);
  if was_playing and g.phase <> 'turn_running' and p_type in ('found', 'pass') then
    return tu.fail('time_over', 'Le temps est écoulé : le tour est terminé.', 409);
  end if;

  if w.role = 'team' and p_type not in ('start_turn', 'found', 'pass') then
    perform tu.event(g.code, 'rejected', jsonb_build_object('role', 'team', 'team', w.team, 'type', p_type, 'why', 'forbidden'));
    return tu.fail('forbidden', 'Action réservée à l''organisateur.', 403);
  end if;
  if w.role = 'organizer' and p_type not in ('configure', 'start_game', 'launch_round', 'pause', 'resume', 'end_turn', 'next_round', 'finish', 'reset', 'release_team', 'debrief_select', 'debrief_focus', 'debrief_tv', 'start_turn') then
    return tu.fail('bad_request', 'Action inconnue : ' || coalesce(p_type, ''));
  end if;

  if p_type = 'configure' then
    if g.phase <> 'lobby' then return tu.fail('wrong_phase', 'Les paramètres ne sont modifiables qu''avant le début de la partie.', 409); end if;
    select * into ns from tu.normalize_settings(pl, g.turn_seconds, g.turns_per_round);
    if not ns.ok then return ns.err; end if;
    g.turn_seconds := ns.seconds; g.turns_per_round := ns.turns;
    perform tu.event(g.code, 'configured', jsonb_build_object('turnSeconds', ns.seconds, 'turnsPerRound', to_jsonb(ns.turns)));

  elsif p_type = 'start_game' then
    if g.phase <> 'lobby' then return tu.fail('wrong_phase', 'Cette action n''est pas possible à cette étape.', 409); end if;
    if g.tok1 is null or g.tok2 is null then return tu.fail('teams_missing', 'Les deux équipes doivent être connectées pour démarrer.', 409); end if;
    g.started_at := clock_timestamp(); g.active_team := 1; g := tu.enter_round(g, 1);

  elsif p_type = 'launch_round' then
    if g.phase <> 'round_intro' then return tu.fail('wrong_phase', 'Cette action n''est pas possible à cette étape.', 409); end if;
    g.phase := 'turn_ready'; perform tu.event(g.code, 'round_launched', jsonb_build_object('round', g.round));

  elsif p_type = 'start_turn' then
    if g.phase <> 'turn_ready' then return tu.fail('wrong_phase', 'Le tour ne peut pas être démarré maintenant.', 409); end if;
    if w.role = 'team' and w.team <> g.active_team then
      perform tu.event(g.code, 'rejected', jsonb_build_object('role', 'team', 'team', w.team, 'type', p_type, 'why', 'not_your_turn'));
      return tu.fail('not_your_turn', 'Ce n''est pas le tour de votre équipe.', 403);
    end if;
    g.turn_id := g.turn_id + 1; g.card_seq := g.card_seq + 1;
    g.turn_ends_at := clock_timestamp() + make_interval(secs => g.turn_seconds); g.paused_remaining_ms := null; g.phase := 'turn_running';
    insert into tu.turns (game, turn_id, round, team, started_at) values (g.code, g.turn_id, g.round, g.active_team, clock_timestamp());
    perform tu.event(g.code, 'turn_started', jsonb_build_object('turnId', g.turn_id, 'team', g.active_team, 'by', w.role));

  elsif p_type in ('found', 'pass') then
    if w.role <> 'team' then return tu.fail('forbidden', 'Seule l''équipe qui joue peut valider ou passer une carte.', 403); end if;
    if w.team <> g.active_team then
      perform tu.event(g.code, 'rejected', jsonb_build_object('role', 'team', 'team', w.team, 'type', p_type, 'why', 'not_your_turn'));
      return tu.fail('not_your_turn', 'Ce n''est pas le tour de votre équipe.', 403);
    end if;
    if g.phase <> 'turn_running' then
      return tu.fail('wrong_phase', case when g.phase = 'paused' then 'La partie est en pause.' else 'Le tour n''a pas commencé.' end, 409);
    end if;
    if clock_timestamp() >= g.turn_ends_at then return tu.fail('time_over', 'Le temps est écoulé.', 409); end if;
    seq_ok := jsonb_typeof(pl->'seq') = 'number' and (pl->>'seq')::numeric = trunc((pl->>'seq')::numeric) and (pl->>'seq')::numeric = g.card_seq;
    if not seq_ok then
      perform tu.event(g.code, 'rejected', jsonb_build_object('role', 'team', 'team', w.team, 'type', p_type, 'why', 'stale_card'));
      return tu.fail('stale_card', 'Cette carte a déjà été traitée.', 409);
    end if;
    card_id := g.deck[1];
    if p_type = 'found' then
      g.deck := g.deck[2:array_length(g.deck, 1)];
      insert into tu.found (game, round, turn_id, team, card_id) values (g.code, g.round, g.turn_id, g.active_team, card_id);
      update tu.turns set found_count = found_count + 1 where game = g.code and turn_id = g.turn_id;
      perform tu.event(g.code, 'found', jsonb_build_object('turnId', g.turn_id, 'team', g.active_team, 'cardId', card_id));
      if coalesce(array_length(g.deck, 1), 0) = 0 then g := tu.end_turn(g, 'deck_empty'); else g.card_seq := g.card_seq + 1; end if;
    else
      g.deck := g.deck[2:array_length(g.deck, 1)] || card_id;
      if not (card_id = any(g.passed)) then g.passed := g.passed || card_id; end if;
      update tu.turns set passed_count = passed_count + 1 where game = g.code and turn_id = g.turn_id;
      perform tu.event(g.code, 'pass', jsonb_build_object('turnId', g.turn_id, 'team', g.active_team, 'cardId', card_id));
      g.card_seq := g.card_seq + 1;
    end if;

  elsif p_type = 'pause' then
    if g.phase <> 'turn_running' then return tu.fail('wrong_phase', 'Aucun tour en cours.', 409); end if;
    g.paused_remaining_ms := greatest(0, (extract(epoch from (g.turn_ends_at - clock_timestamp())) * 1000)::int);
    g.turn_ends_at := null; g.phase := 'paused'; g.card_seq := g.card_seq + 1;
    perform tu.event(g.code, 'paused', jsonb_build_object('remainingMs', g.paused_remaining_ms));

  elsif p_type = 'resume' then
    if g.phase <> 'paused' then return tu.fail('wrong_phase', 'La partie n''est pas en pause.', 409); end if;
    g.turn_ends_at := clock_timestamp() + make_interval(secs => g.paused_remaining_ms / 1000.0); g.paused_remaining_ms := null;
    g.phase := 'turn_running'; g.card_seq := g.card_seq + 1; perform tu.event(g.code, 'resumed');

  elsif p_type = 'end_turn' then
    if g.phase not in ('turn_running', 'paused') then return tu.fail('wrong_phase', 'Aucun tour en cours.', 409); end if;
    g := tu.end_turn(g, 'organizer');

  elsif p_type = 'next_round' then
    if g.phase <> 'round_end' then return tu.fail('wrong_phase', 'La manche n''est pas terminée.', 409); end if;
    if g.round >= 3 then g := tu.finish_game(g, 'completed'); else g := tu.enter_round(g, g.round + 1); end if;

  elsif p_type = 'finish' then
    if g.phase = 'lobby' then return tu.fail('wrong_phase', 'La partie n''a pas commencé.', 409); end if;
    if g.phase = 'finished' then return tu.fail('wrong_phase', 'La partie est déjà terminée.', 409); end if;
    g := tu.finish_game(g, 'organizer');

  elsif p_type = 'reset' then
    delete from tu.found where game = g.code; delete from tu.turns where game = g.code;
    g.phase := 'lobby'; g.round := 0; g.turns_played := 0; g.active_team := 1; g.last_turn_team := null; g.turn_ends_at := null; g.paused_remaining_ms := null;
    g.deck := '{}'; g.passed := '{}'; g.started_at := null; g.finished_at := null; g.debrief := '{"selected":null,"focus":0,"tv":false}'; g.card_seq := g.card_seq + 1;
    perform tu.event(g.code, 'reset');

  elsif p_type = 'release_team' then
    if jsonb_typeof(pl->'team') <> 'number' or (pl->>'team')::int not in (1, 2) then return tu.fail('bad_request', 'Équipe inconnue.'); end if;
    t := (pl->>'team')::int;
    if t = 1 then g.tok1 := null; update tu.games set seen1 = null where code = g.code; else g.tok2 := null; update tu.games set seen2 = null where code = g.code; end if;
    perform tu.event(g.code, 'team_released', jsonb_build_object('team', t));

  elsif p_type = 'debrief_select' then
    if g.phase <> 'finished' then return tu.fail('wrong_phase', 'Le débrief est disponible à la fin de la partie.', 409); end if;
    ids := pl->'ids';
    if jsonb_typeof(ids) <> 'array' or exists (select 1 from jsonb_array_elements_text(ids) x where x not in (select id from tu.cards))
       or (select count(distinct x) from jsonb_array_elements_text(ids) x) <> jsonb_array_length(ids) then return tu.fail('bad_request', 'Sélection invalide.'); end if;
    f := least(coalesce((g.debrief->>'focus')::int, 0), greatest(0, jsonb_array_length(ids) - 1));
    g.debrief := jsonb_set(jsonb_set(g.debrief, '{selected}', ids), '{focus}', to_jsonb(f));

  elsif p_type = 'debrief_focus' then
    if g.phase <> 'finished' then return tu.fail('wrong_phase', 'Cette action n''est pas possible à cette étape.', 409); end if;
    n := coalesce(jsonb_array_length(g.debrief->'selected'), 0);
    if jsonb_typeof(pl->'index') <> 'number' or (pl->>'index')::numeric <> trunc((pl->>'index')::numeric) or (pl->>'index')::int < 0 or (pl->>'index')::int >= greatest(1, n) then
      return tu.fail('bad_request', 'Index invalide.');
    end if;
    g.debrief := jsonb_set(g.debrief, '{focus}', to_jsonb((pl->>'index')::int));

  elsif p_type = 'debrief_tv' then
    if g.phase <> 'finished' then return tu.fail('wrong_phase', 'Le débrief est disponible à la fin de la partie.', 409); end if;
    if jsonb_typeof(pl->'visible') <> 'boolean' then return tu.fail('bad_request', 'Valeur « visible » manquante.'); end if;
    g.debrief := jsonb_set(g.debrief, '{tv}', pl->'visible');

  else
    return tu.fail('bad_request', 'Action inconnue : ' || coalesce(p_type, ''));
  end if;

  perform tu.save(g);
  perform tu.touch(g, w.role, w.team);
  select * into g from tu.games where code = g.code;
  return jsonb_build_object('ok', true, 'view', tu.project(g, w.role, w.team));
end $$;

-- Nettoyage des anciennes parties (à lancer à la main ou via pg_cron) : select public.tu_purge(60);
create or replace function tu.purge(p_days int) returns int language plpgsql volatile as $$
declare n int; begin delete from tu.games where updated_at < clock_timestamp() - make_interval(days => p_days); get diagnostics n = row_count; return n; end $$;

-- ------------------------------------------------------------------------------------------ droits
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('tu') loop
    execute format('revoke all on function %s from public', r.sig);
  end loop;
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'tu\_%' loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('grant execute on function %s to anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('grant execute on function %s to authenticated', r.sig); end if;
  end loop;
end $$;

-- Généré par scripts/build-supabase.js à partir de data/cards.json — ne pas modifier à la main.
insert into tu.cards (id, ord, term, family_id, family, family_icon, difficulty, difficulty_label, difficulty_rank, definition, example, job) values
('C01','0','Écoquartier','F1','Urbanisme et aménagement','city','facile','Facile',1,'Quartier conçu selon les principes du développement durable : sobriété énergétique, mixité des habitants et des usages, mobilités douces, gestion de l''eau et place de la nature en ville.','Le quartier De Bonne à Grenoble, ancienne caserne reconvertie, a reçu en 2009 le Grand Prix national ÉcoQuartier.','Urbaniste'),
('C02','1','PLU','F1','Urbanisme et aménagement','city','intermediaire','Intermédiaire',2,'Plan Local d''Urbanisme : document qui fixe, à l''échelle d''une commune ou d''une intercommunalité (PLUi), les règles de construction et d''usage des sols.','C''est le PLU qui indique si l''on peut construire un immeuble de quatre étages sur telle parcelle ou si elle doit rester agricole.','Instructeur du droit des sols'),
('C03','2','ZAN','F1','Urbanisme et aménagement','city','expert','Expert',3,'Zéro Artificialisation Nette : objectif national issu de la loi Climat et Résilience (2021) visant à stopper l''artificialisation des sols d''ici 2050, avec une première étape de réduction de moitié du rythme de consommation d''espaces naturels, agricoles et forestiers d''ici 2031.','Pour ouvrir un nouveau lotissement, une commune doit d''abord chercher à reconstruire sur des terrains déjà urbanisés ou à renaturer une surface équivalente ailleurs.','Urbaniste en collectivité'),
('C04','3','Densification urbaine','F1','Urbanisme et aménagement','city','intermediaire','Intermédiaire',2,'Fait d''accueillir davantage de logements ou d''activités dans les espaces déjà urbanisés plutôt que d''étendre la ville sur les terres agricoles ou naturelles.','Construire un petit immeuble dans une « dent creuse » entre deux maisons, ou surélever un bâtiment de deux étages.','Urbaniste'),
('C05','4','Friche industrielle','F1','Urbanisme et aménagement','city','facile','Facile',1,'Terrain ou bâtiment autrefois occupé par une activité industrielle, aujourd''hui abandonné ou sous-utilisé, que l''on peut reconvertir (parfois après dépollution).','À Nantes, les anciens chantiers navals de l''île de Nantes sont devenus un quartier mêlant logements, bureaux, écoles et équipements culturels.','Chef de projet de renouvellement urbain'),
('C06','5','Zone humide','F2','Environnement et biodiversité','leaf','facile','Facile',1,'Territoire où l''eau domine, de façon permanente ou temporaire (marais, tourbières, mares, prairies inondables). Elle filtre l''eau, ralentit les crues et abrite une grande biodiversité.','Le Marais poitevin ou la Camargue sont de grandes zones humides françaises.','Chargé de mission environnement'),
('C07','6','Trame verte et bleue','F2','Environnement et biodiversité','leaf','intermediaire','Intermédiaire',2,'Réseau de continuités écologiques, terrestres (verte) et aquatiques (bleue), qui permet aux espèces de se déplacer, se nourrir et se reproduire malgré l''urbanisation.','Un passage à faune au-dessus d''une autoroute, une haie reliant deux bois ou la restauration d''une rivière pour la rendre franchissable par les poissons.','Écologue'),
('C08','7','Biodiversité','F2','Environnement et biodiversité','leaf','facile','Facile',1,'Diversité du vivant à toutes les échelles : variété des espèces, diversité génétique au sein de chaque espèce et variété des écosystèmes.','Un parc urbain avec prairie fleurie, mare et vieux arbres accueille bien plus d''oiseaux, d''insectes et de plantes qu''une pelouse tondue ras.','Écologue'),
('C09','8','Artificialisation des sols','F2','Environnement et biodiversité','leaf','intermediaire','Intermédiaire',2,'Transformation d''un sol naturel, agricole ou forestier en sol bâti ou imperméabilisé (routes, parkings, bâtiments), qui altère ses fonctions écologiques.','Un champ transformé en zone commerciale avec grand parking goudronné ne peut plus absorber l''eau de pluie ni nourrir une culture.','Géomaticien'),
('C10','9','Réserve naturelle','F2','Environnement et biodiversité','leaf','facile','Facile',1,'Espace protégé par une réglementation pour préserver un patrimoine naturel remarquable (faune, flore, géologie), géré par un organisme gestionnaire.','La réserve naturelle nationale des Sept-Îles, en Côtes-d''Armor, protège des colonies d''oiseaux marins.','Conservateur de réserve naturelle'),
('C11','10','Piste cyclable','F3','Mobilités et transports','tram','facile','Facile',1,'Voie réservée aux cycles, séparée de la circulation motorisée, qui sécurise les déplacements à vélo.','La piste cyclable bidirectionnelle de la rue de Rivoli, à Paris, aménagée en 2020.','Chargé de mission mobilités'),
('C12','11','Mobilité douce','F3','Mobilités et transports','tram','facile','Facile',1,'Déplacements qui n''utilisent pas de moteur thermique et émettent très peu de gaz à effet de serre : marche, vélo, trottinette, rollers…','Aller au lycée à pied ou à vélo plutôt qu''en voiture.','Chargé de mission mobilités'),
('C13','12','Tramway','F3','Mobilités et transports','tram','facile','Facile',1,'Transport urbain électrique circulant sur rails, le plus souvent sur une voie qui lui est réservée, d''une capacité intermédiaire entre le bus et le métro.','Le réseau de tramway de Strasbourg ou de Bordeaux, qui accompagne souvent la requalification des rues et des places.','Ingénieur transports'),
('C14','13','Intermodalité','F3','Mobilités et transports','tram','intermediaire','Intermédiaire',2,'Possibilité d''enchaîner plusieurs modes de transport au cours d''un même déplacement, avec des correspondances et une tarification facilitées.','Rejoindre la gare à vélo, prendre le train, puis un tramway avec un seul titre de transport.','Ingénieur transports'),
('C15','14','Mobilité inclusive','F3','Mobilités et transports','tram','expert','Expert',3,'Mobilité accessible à toutes et tous, quels que soient l''âge, le handicap, les revenus ou le lieu de vie : accessibilité, tarifs sociaux, transport à la demande, information claire.','Un bus à plancher bas avec annonces sonores et visuelles, et un service de transport à la demande pour les villages isolés.','Chargé de mission mobilités'),
('C16','15','Logement social','F4','Architecture et habitat','house','facile','Facile',1,'Logement à loyer modéré, attribué sous conditions de ressources et géré principalement par des bailleurs sociaux (HLM).','La loi SRU impose à de nombreuses communes de compter jusqu''à 25 % de logements sociaux parmi leurs résidences principales.','Chargé de mission habitat'),
('C17','16','Réhabilitation','F4','Architecture et habitat','house','intermediaire','Intermédiaire',2,'Travaux importants sur un bâtiment existant pour améliorer son confort, sa performance énergétique ou changer son usage, sans le démolir.','Isoler et moderniser un immeuble des années 1970, ou transformer une ancienne usine en logements.','Architecte'),
('C18','17','Habitat participatif','F4','Architecture et habitat','house','intermediaire','Intermédiaire',2,'Démarche dans laquelle des habitants conçoivent, financent et gèrent ensemble leur futur logement, avec des espaces mutualisés (buanderie, jardin, chambre d''amis…).','Un immeuble construit par ses futurs habitants, avec salle commune, potager et atelier partagés.','Architecte'),
('C19','18','Étalement urbain','F4','Architecture et habitat','house','intermediaire','Intermédiaire',2,'Extension de la ville vers ses périphéries agricoles et naturelles, généralement à faible densité (lotissements, zones commerciales), qui accroît la dépendance à la voiture.','Des lotissements pavillonnaires et des zones commerciales qui s''étendent autour d''une ville moyenne, loin des transports en commun.','Urbaniste'),
('C20','19','Espace public','F4','Architecture et habitat','house','facile','Facile',1,'Lieu ouvert à toutes et tous et librement accessible : rues, places, parcs, berges. C''est un espace de circulation, de rencontre et de vie collective.','Une place rendue aux piétons, avec des bancs, des arbres et une fontaine, où l''on peut se retrouver gratuitement.','Paysagiste concepteur'),
('C21','20','SIG','F5','Géographie et cartographie','map','expert','Expert',3,'Système d''Information Géographique : outil qui permet de collecter, stocker, analyser et représenter sur des cartes des données localisées.','Avec un logiciel comme QGIS, on croise la carte des zones inondables et celle des écoles pour repérer les établissements exposés.','Géomaticien'),
('C22','21','Cartographie','F5','Géographie et cartographie','map','facile','Facile',1,'Ensemble des techniques de conception, de réalisation et d''étude des cartes, qui représentent un territoire de façon simplifiée et lisible.','Le plan d''un réseau de transports en commun ou une carte de l''occupation des sols d''une commune.','Cartographe'),
('C23','22','Littoral','F5','Géographie et cartographie','map','facile','Facile',1,'Zone de contact entre la terre et la mer, soumise à de fortes pressions (urbanisation, tourisme) et encadrée en France par la loi Littoral de 1986.','La loi Littoral limite les constructions près du rivage : en dehors des espaces urbanisés, la bande des 100 mètres est en principe inconstructible.','Chargé de mission littoral'),
('C24','23','Échelle cartographique','F5','Géographie et cartographie','map','intermediaire','Intermédiaire',2,'Rapport entre une distance mesurée sur la carte et la distance réelle sur le terrain. Plus le dénominateur est petit, plus la carte est détaillée.','Sur une carte au 1/25 000, 1 centimètre représente 250 mètres.','Géomaticien'),
('C25','24','Zonage','F5','Géographie et cartographie','map','intermediaire','Intermédiaire',2,'Découpage d''un territoire en zones (urbaines, à urbaniser, agricoles, naturelles) auxquelles s''appliquent des règles différentes d''occupation du sol.','Dans un PLU : zone U (urbaine), AU (à urbaniser), A (agricole) et N (naturelle).','Urbaniste'),
('C26','25','Inondation','F6','Risques naturels et adaptation climatique','wave','facile','Facile',1,'Submersion temporaire par l''eau d''un terrain habituellement hors d''eau : débordement d''un cours d''eau, ruissellement, remontée de nappe ou submersion marine.','La crue de la Seine en juin 2016 a touché Paris et sa région.','Chargé de prévention des risques'),
('C27','26','Îlot de chaleur urbain','F6','Risques naturels et adaptation climatique','wave','intermediaire','Intermédiaire',2,'Phénomène par lequel la température en ville est plus élevée que dans les campagnes voisines, à cause du béton, de l''asphalte et du manque de végétation et d''eau.','Une place très minérale peut être plusieurs degrés plus chaude qu''un parc voisin ; planter des arbres et désimperméabiliser les sols rafraîchit le quartier.','Paysagiste concepteur'),
('C28','27','Submersion marine','F6','Risques naturels et adaptation climatique','wave','intermediaire','Intermédiaire',2,'Inondation temporaire de la zone côtière par la mer lors d''événements météo-marins extrêmes : tempête, forte marée, surcote.','La tempête Xynthia, en février 2010, a provoqué des submersions en Vendée et en Charente-Maritime.','Chargé de prévention des risques'),
('C29','28','Adaptation climatique','F6','Risques naturels et adaptation climatique','wave','intermediaire','Intermédiaire',2,'Ensemble des actions qui permettent de s''ajuster aux effets actuels et futurs du changement climatique pour réduire les vulnérabilités des territoires et des habitants.','Désimperméabiliser une cour d''école, planter des arbres pour l''ombre et créer des zones d''expansion de crues.','Chargé de mission climat-énergie'),
('C30','29','Retrait-gonflement des argiles','F6','Risques naturels et adaptation climatique','wave','expert','Expert',3,'Variation de volume des sols argileux selon leur teneur en eau : ils gonflent quand ils sont humides et se rétractent en période de sécheresse, ce qui peut fissurer les bâtiments.','Une maison individuelle se fissure après plusieurs étés secs ; dans les zones exposées, une étude de sol est exigée avant de construire.','Ingénieur géotechnicien'),
('C31','30','Concertation','F7','Participation citoyenne et concertation','people','facile','Facile',1,'Démarche qui associe habitants, associations et acteurs concernés à l''élaboration d''un projet, avant que la décision ne soit prise.','Des ateliers avec les riverains pour décider ensemble du réaménagement d''une place.','Chargé de concertation'),
('C32','31','Enquête publique','F7','Participation citoyenne et concertation','people','intermediaire','Intermédiaire',2,'Procédure légale qui permet au public de s''informer sur un projet et de formuler des observations, sous la conduite d''un commissaire enquêteur indépendant.','Avant l''approbation d''un PLU, le dossier est consultable en mairie et en ligne pendant au moins 30 jours.','Commissaire enquêteur'),
('C33','32','Budget participatif','F7','Participation citoyenne et concertation','people','facile','Facile',1,'Dispositif par lequel une collectivité consacre une partie de son budget à des projets proposés, puis votés, par les habitants.','À Paris, le budget participatif existe depuis 2014 : les habitants votent pour financer des projets comme des jardins partagés ou des pistes cyclables.','Chargé de participation citoyenne'),
('C34','33','Réunion publique','F7','Participation citoyenne et concertation','people','facile','Facile',1,'Rencontre ouverte à toutes et tous pour présenter un projet, répondre aux questions et recueillir les avis des habitants.','La mairie présente le projet de nouveau tramway à la salle des fêtes et répond aux questions des riverains.','Chargé de concertation'),
('C35','34','Démocratie participative','F7','Participation citoyenne et concertation','people','intermediaire','Intermédiaire',2,'Ensemble des pratiques qui associent les citoyens aux décisions publiques, en complément de la démocratie représentative (les élections).','Un conseil de quartier, une assemblée citoyenne ou une consultation en ligne sur un projet de la ville.','Chargé de participation citoyenne'),
('C36','35','Urbaniste','F8','Métiers de l''aménagement','helmet','facile','Facile',1,'Professionnel qui étudie, conçoit et accompagne l''évolution des villes et des territoires : planification, projets urbains, règles d''usage des sols.','Il rédige le PLU d''une commune ou imagine la reconversion d''une friche en nouveau quartier.','Urbaniste (collectivité, agence d''urbanisme, bureau d''études)'),
('C37','36','Géomaticien','F8','Métiers de l''aménagement','helmet','intermediaire','Intermédiaire',2,'Spécialiste du traitement des données géographiques : il collecte, analyse et cartographie l''information localisée grâce aux SIG.','Il produit la carte des îlots de chaleur d''une métropole pour aider les élus à choisir où planter des arbres.','Géomaticien (collectivité, bureau d''études, IGN)'),
('C38','37','Paysagiste concepteur','F8','Métiers de l''aménagement','helmet','intermediaire','Intermédiaire',2,'Professionnel qui conçoit et aménage les espaces extérieurs (parcs, places, berges, jardins) en tenant compte du végétal, des usages et du paysage.','Il dessine le réaménagement d''un parc urbain ou d''une place plantée d''arbres.','Paysagiste concepteur (agence de paysage, collectivité)'),
('C39','38','Chargé de mission environnement','F8','Métiers de l''aménagement','helmet','intermediaire','Intermédiaire',2,'Professionnel (collectivité, association, bureau d''études) qui met en œuvre une politique environnementale : biodiversité, eau, déchets, énergie, sensibilisation.','Il pilote le plan de végétalisation d''une commune et anime des ateliers de sensibilisation auprès des habitants.','Chargé de mission environnement (collectivité, association)'),
('C40','39','Chef de projet aménagement','F8','Métiers de l''aménagement','helmet','intermediaire','Intermédiaire',2,'Professionnel qui pilote un projet d''aménagement de bout en bout : études, budget, calendrier et coordination des élus, architectes, entreprises et habitants.','Il coordonne la transformation d''une friche en quartier mixte, de la première étude à la livraison des logements.','Chef de projet aménagement (aménageur, collectivité)')
on conflict (id) do update set ord=excluded.ord, term=excluded.term, family_id=excluded.family_id, family=excluded.family, family_icon=excluded.family_icon,
  difficulty=excluded.difficulty, difficulty_label=excluded.difficulty_label, difficulty_rank=excluded.difficulty_rank, definition=excluded.definition, example=excluded.example, job=excluded.job;
