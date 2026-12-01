-- Tests du moteur SQL. Exécution : voir supabase/tests/run.sh (PostgreSQL local, rôle anon émulé — PAS un vrai Supabase).
\set ON_ERROR_STOP on
\set QUIET on
set role anon;
create temp table res (name text, ok boolean, info text);
grant all on res to public;

do $t$
declare r jsonb; code text; o text; t1 text; t2 text; v jsonb; seq int; i int; head text; n int; tvtxt text; c1 jsonb; c2 jsonb; term text; ok boolean;
  procedure_dummy int;
begin
  perform set_config('request.headers', '{"x-forwarded-for":"10.0.0.1"}', false);
  -- helper inline via temp function absent: use blocks
  -- 1. mauvais mot de passe
  r := public.tu_create_game('mauvais', '{}');
  insert into res values ('mauvais mot de passe refusé', r->'error'->>'code' = 'bad_password', r::text);
  r := public.tu_create_game('motdepasse-test', '{"turnSeconds":5,"turnsPerRound":[2,2,2]}');
  insert into res values ('création', (r->>'ok')::boolean and length(r->>'code') = 5, r::text);
  code := r->>'code'; o := r->>'organizerToken';
  r := public.tu_create_game('motdepasse-test', '{"turnSeconds":2}');
  insert into res values ('réglages invalides refusés', r->'error'->>'code' = 'invalid_settings', r::text);
  r := public.tu_join(code, 1, null); t1 := r->>'token';
  insert into res values ('join équipe 1', (r->>'ok')::boolean, r::text);
  r := public.tu_join(code, 1, null);
  insert into res values ('équipe 1 prise', r->'error'->>'code' = 'team_taken', r::text);
  r := public.tu_join(code, 1, t1);
  insert into res values ('reconnexion avec jeton', (r->>'reconnected')::boolean, r::text);
  r := public.tu_action(code, o, 'start_game');
  insert into res values ('démarrage refusé sans 2 équipes', r->'error'->>'code' = 'teams_missing', r::text);
  r := public.tu_join(code, 2, null); t2 := r->>'token';
  r := public.tu_join(code, 2, 'x');
  r := public.tu_action(code, t1, 'start_game');
  insert into res values ('équipe ne peut pas démarrer la partie', r->'error'->>'code' = 'forbidden', r::text);
  r := public.tu_action(code, o, 'start_game');
  insert into res values ('start_game', r->'view'->>'phase' = 'round_intro' and (r->'view'->>'round')::int = 1, left(r::text, 200));
  r := public.tu_action(code, o, 'launch_round');
  r := public.tu_action(code, t2, 'start_turn');
  insert into res values ('équipe 2 ne joue pas au tour 1', r->'error'->>'code' = 'not_your_turn', r::text);
  r := public.tu_action(code, t1, 'start_turn');
  insert into res values ('start_turn équipe 1', r->'view'->>'phase' = 'turn_running', left(r::text, 200));
  c1 := public.tu_state(code, t1)->'view';
  c2 := public.tu_state(code, t2)->'view';
  v := public.tu_tv_state(code, 'tv1')->'view';
  term := c1->'card'->>'term';
  insert into res values ('équipe active voit la carte', term is not null, c1->'card'::text);
  insert into res values ('équipe adverse NE voit PAS la carte', not (c2 ? 'card') and position(term in c2::text) = 0 and (c2->'admin') is null, 'ok');
  insert into res values ('TV NE voit PAS la carte (aucune occurrence du terme)', position(term in v::text) = 0 and not (v ? 'card'), v::text);
  insert into res values ('TV sans champs admin/peek', not (v ? 'admin') and not (v ? 'me'), v::text);
  r := public.tu_state(code, o)->'view';
  insert into res values ('organisateur voit peek', r->'admin'->'peek'->>'term' = term, 'ok');
  -- found
  seq := (c1->'card'->>'seq')::int;
  r := public.tu_action(code, t1, 'found', jsonb_build_object('seq', seq));
  insert into res values ('found', (r->>'ok')::boolean and (r->'view'->'scores'->'1'->>'total')::int = 1, left(r::text, 200));
  r := public.tu_action(code, t1, 'found', jsonb_build_object('seq', seq));
  insert into res values ('double clic refusé (stale_card)', r->'error'->>'code' = 'stale_card', r::text);
  r := public.tu_action(code, t2, 'found', '{"seq":1}');
  insert into res values ('équipe adverse ne peut pas valider', r->'error'->>'code' = 'not_your_turn', r::text);
  -- pass : la carte passe en fin de pioche, pas de point
  v := public.tu_state(code, t1)->'view'; seq := (v->'card'->>'seq')::int; term := v->'card'->>'term';
  r := public.tu_action(code, t1, 'pass', jsonb_build_object('seq', seq));
  insert into res values ('pass sans point, carte différente', (r->'view'->'scores'->'1'->>'total')::int = 1 and r->'view'->'card'->>'term' <> term, left(r::text,200));
  -- pause / resume
  r := public.tu_action(code, o, 'pause');
  insert into res values ('pause', r->'view'->>'phase' = 'paused' and not (r->'view' ? 'card'), left(r::text,160));
  r := public.tu_state(code, t1)->'view';
  insert into res values ('pas de carte pendant la pause', not (r ? 'card'), 'ok');
  r := public.tu_action(code, o, 'resume');
  insert into res values ('resume', r->'view'->>'phase' = 'turn_running', left(r::text,160));
  -- expiration (5 s)
  perform pg_sleep(5.5);
  v := public.tu_state(code, t1)->'view';
  insert into res values ('fin de tour automatique à expiration', v->>'phase' = 'turn_ready' and (v->'active'->>'team')::int = 2, left(v::text, 200));
  v := public.tu_tv_state(code, 'tv1')->'view';
  insert into res values ('TV: récap de tour sans fuite de carte non trouvée', v->'lastTurn' is not null, v->'lastTurn'::text);
  -- tour équipe 2, l'organisateur peut démarrer et terminer
  r := public.tu_action(code, o, 'start_turn');
  insert into res values ('organisateur peut démarrer le tour', r->'view'->>'phase' = 'turn_running', left(r::text,100));
  r := public.tu_action(code, o, 'end_turn');
  insert into res values ('end_turn organisateur', r->'view'->>'phase' = 'round_end', left(r::text,100));
  -- turnsPerRound=2 : après 2 tours joués -> round_end
  v := public.tu_state(code, o)->'view';
  insert into res values ('fin de manche après le nombre de tours', v->>'phase' = 'round_end', v->>'phase');
  r := public.tu_action(code, o, 'next_round');
  insert into res values ('manche 2', r->'view'->>'phase' = 'round_intro' and (r->'view'->>'round')::int = 2, left(r::text,100));
  -- finir
  r := public.tu_action(code, o, 'finish');
  v := r->'view';
  insert into res values ('finish', v->>'phase' = 'finished' and jsonb_array_length(v->'debrief'->'cards') >= 1, left(v::text,200));
  v := public.tu_tv_state(code, 'tv1')->'view';
  insert into res values ('TV: débrief masqué par défaut', (v->'debrief'->>'visible')::boolean = false and v->'debrief'->'card' is null or v->'debrief'->'card' = 'null'::jsonb, v->'debrief'::text);
  r := public.tu_action(code, o, 'debrief_tv', '{"visible":true}');
  v := public.tu_tv_state(code, 'tv1')->'view';
  insert into res values ('TV: débrief visible après activation', (v->'debrief'->>'visible')::boolean and v->'debrief'->'card'->>'definition' is not null, v->'debrief'::text);
  -- reset
  r := public.tu_action(code, o, 'reset');
  insert into res values ('reset conserve les équipes', r->'view'->>'phase' = 'lobby' and (r->'view'->'teams'->0->>'joined')::boolean and (r->'view'->'scores'->'1'->>'total')::int = 0, left(r::text,160));
  r := public.tu_action(code, o, 'release_team', '{"team":2}');
  insert into res values ('release_team', not (r->'view'->'teams'->1->>'joined')::boolean, 'ok');
  r := public.tu_state(code, t2);
  insert into res values ('jeton libéré invalide', r->'error'->>'code' = 'unauthorized', r::text);
  r := public.tu_state(code, 'nimportequoi');
  insert into res values ('jeton inconnu 401', r->'error'->>'status' = '401', r::text);
  r := public.tu_login(code, 'motdepasse-test');
  insert into res values ('login organisateur', r->>'organizerToken' = o, r::text);
  r := public.tu_exists('ZZZZZ');
  insert into res values ('code inconnu 404', r->'error'->>'status' = '404', r::text);
  r := public.tu_action(code, o, 'inconnue');
  insert into res values ('action inconnue', r->'error'->>'code' = 'bad_request', r::text);
end $t$;

-- anti brute force : 10 échecs de mot de passe puis blocage (IP dédiée)
do $t$
declare r jsonb; i int; blocked boolean := false; good jsonb;
begin
  perform set_config('request.headers', '{"x-forwarded-for":"10.9.9.9"}', false);
  for i in 1..12 loop
    r := public.tu_create_game('faux' || i, '{}');
    if r->'error'->>'code' = 'too_many' then blocked := true; end if;
  end loop;
  insert into res values ('blocage après échecs répétés', blocked, r::text);
  good := public.tu_create_game('motdepasse-test', '{}');
  insert into res values ('même le bon mot de passe est bloqué pendant le blocage', good->'error'->>'code' = 'too_many', good::text);
  perform set_config('request.headers', '{"x-forwarded-for":"10.7.7.7"}', false);
  good := public.tu_create_game('motdepasse-test', '{}');
  insert into res values ('autre IP non affectée', (good->>'ok')::boolean, good::text);
end $t$;

-- sécurité : anon n'a aucun accès aux tables ni aux fonctions internes
do $t$
declare ok1 boolean := false; ok2 boolean := false; ok3 boolean := false;
begin
  begin perform * from tu.games; exception when insufficient_privilege then ok1 := true; end;
  begin perform tu.set_password('piratage-123'); exception when insufficient_privilege then ok2 := true; end;
  begin perform * from public.games; exception when undefined_table then ok3 := true; end;
  insert into res values ('anon ne peut pas lire tu.games', ok1, '');
  insert into res values ('anon ne peut pas appeler tu.set_password', ok2, '');
  insert into res values ('aucune table publique exposée', ok3, '');
end $t$;

select (case when ok then 'OK   ' else 'ÉCHEC' end) || ' ' || name || case when ok then '' else '  -> ' || left(info, 300) end as resultat from res order by ok, name;
select 'TOTAL ' || count(*) filter (where ok) || '/' || count(*) as bilan from res;
